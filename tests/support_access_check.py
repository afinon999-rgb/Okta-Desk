import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError


path = Path(__file__).resolve().parents[1] / 'scripts/check-support-access.py'
spec = importlib.util.spec_from_file_location('support_access_check', path)
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


def catalog(write=True):
    names = check.READ_TOOLS | (check.WRITE_TOOLS if write else set())
    return {'tools': [{'name': name} for name in sorted(names)]}


class SupportAccessCheck(unittest.TestCase):
    def test_reads_both_formats_and_all_pages_without_printing_records_or_tokens(self):
        labels = {'sample-brew-key': 'brew', 'sample-fest-key': 'fest'}
        reads = []

        def fake_api(opener, token, payload=None):
            workspace = labels[token]
            if payload is None:
                return catalog(write=workspace == 'brew')
            self.assertEqual(payload['tool'], 'support_reports')
            args = payload['arguments']
            reads.append((workspace, args['status'], args.get('before')))
            if workspace == 'fest' or args['status'] == 'in_progress':
                return {'items': [], 'before': None}
            page_id = 'first' if 'before' not in args else 'second'
            row = {'id': page_id, 'workspace': 'brew', 'status': 'new', 'description': 'private-example'}
            return {'items': [row], 'before': 30 if page_id == 'first' else None}

        secrets = {'OKTA_SUPPORT_BREW_TOKEN': 'sample-brew-key', 'OKTA_SUPPORT_FEST_TOKEN': 'sample-fest-key'}
        output = io.StringIO()
        with patch.dict(os.environ, secrets, clear=True), patch.object(check, 'request_api', fake_api), contextlib.redirect_stdout(output):
            self.assertEqual(check.main(include_fest=True), 1)
        self.assertIn('Окта-Брю — «Новое» 2, «В работе» 0. Права на ответы выданы.', output.getvalue())
        self.assertIn('Окта-Фест — «Новое» 0, «В работе» 0. Права на ответы отсутствуют.', output.getvalue())
        self.assertIn(('brew', 'new', 30), reads)
        for value in [*labels, 'private-example']:
            self.assertNotIn(value, output.getvalue())

    def test_empty_queues(self):
        def request(payload=None):
            return catalog() if payload is None else {'items': [], 'before': None}
        self.assertEqual(check.inspect_access(request, 'fest'), (0, 0, True))

    def test_default_checks_only_brew_even_with_an_unused_fest_binding(self):
        for fest_value in (None, 'unused-fest', 'sample-brew'):
            secrets = {'OKTA_SUPPORT_BREW_TOKEN': 'sample-brew'}
            if fest_value:
                secrets['OKTA_SUPPORT_FEST_TOKEN'] = fest_value
            with self.subTest(fest_value=fest_value), patch.dict(os.environ, secrets, clear=True):
                with patch.object(check, 'request_api') as api, contextlib.redirect_stdout(io.StringIO()) as output:
                    empty = {'items': [], 'before': None}
                    api.side_effect = [catalog(), empty, empty]
                    self.assertEqual(check.main(), 0)
                    self.assertEqual([call.args[1] for call in api.call_args_list], ['sample-brew'] * 3)
                    self.assertNotIn('Фест', output.getvalue())

    def test_missing_brew_binding_mentions_only_brew_by_default(self):
        with patch.dict(os.environ, {'OKTA_SUPPORT_FEST_TOKEN': 'unused-fest'}, clear=True):
            with patch.object(check, 'request_api') as api, contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(check.main(), 1)
                self.assertIn('OKTA_SUPPORT_BREW_TOKEN', output.getvalue())
                self.assertNotIn('Фест', output.getvalue())
                api.assert_not_called()

    def test_rejects_mixed_formats_and_repeated_pages(self):
        row = {'id': 'example', 'workspace': 'fest', 'status': 'new'}
        def repeated_page(payload):
            return {'items': [row], 'before': 10}
        with self.assertRaises(check.AccessCheckError):
            check.count_reports(repeated_page, 'brew', 'new')
        with self.assertRaises(check.AccessCheckError):
            check.count_reports(repeated_page, 'fest', 'new')

    def test_missing_and_duplicate_bindings_never_send_a_request(self):
        for values in [{}, {'OKTA_SUPPORT_BREW_TOKEN': 'same', 'OKTA_SUPPORT_FEST_TOKEN': 'same'}]:
            with self.subTest(values=bool(values)), patch.dict(os.environ, values, clear=True):
                with patch.object(check, 'request_api') as api, contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(check.main(include_fest=True), 1)
                    api.assert_not_called()

    def test_server_errors_only_report_status(self):
        error = HTTPError(check.ENDPOINT, 401, 'private-server-message', {}, io.BytesIO(b'private-response-body'))
        with patch.dict(os.environ, {'OKTA_SUPPORT_BREW_TOKEN': 'sample-key'}, clear=True):
            with patch.object(check, 'request_api', side_effect=error), contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(check.main(), 1)
        self.assertIn('HTTP 401', output.getvalue())
        self.assertNotIn('private-', output.getvalue())
        self.assertNotIn('sample-key', output.getvalue())

    def test_production_requests_use_fixed_https_destination_and_never_redirect(self):
        opener = Mock()
        opener.open.return_value = io.BytesIO(b'{"items":[],"before":null}')
        result = check.request_api(opener, 'example', {'tool': 'support_reports', 'arguments': {'status': 'new'}})
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, 'https://desk.oktabrew.ru/api/assistant/run')
        self.assertEqual(request.get_header('X-okta-token'), 'example')
        self.assertEqual(request.get_method(), 'POST')
        self.assertEqual(json.loads(request.data)['tool'], 'support_reports')
        self.assertEqual(result['items'], [])
        self.assertIsNone(check.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://example.invalid/'))


if __name__ == '__main__':
    unittest.main()
