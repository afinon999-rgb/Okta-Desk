#!/usr/bin/env python3
"""Проверить доступ к обращениям Окта-Брю и посчитать открытые обращения."""

import argparse
import json
import os
import sys
from functools import partial
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener


ENDPOINT = 'https://desk.oktabrew.ru/api/assistant/run'
BREW = ('brew', 'Окта-Брю', 'OKTA_SUPPORT_BREW_TOKEN')
FEST = ('fest', 'Окта-Фест', 'OKTA_SUPPORT_FEST_TOKEN')
READ_TOOLS = {'support_reports', 'support_messages', 'support_screenshot'}
WRITE_TOOLS = {'support_post_message', 'support_update'}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class AccessCheckError(Exception):
    pass


def request_api(opener, token, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    request = Request(ENDPOINT, data=data, headers={
        'X-Okta-Token': token,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
    })
    with opener.open(request, timeout=20) as response:
        return json.load(response)


def count_reports(request, workspace, status):
    cursor = None
    seen = set()
    while True:
        arguments = {'status': status}
        if cursor is not None:
            arguments['before'] = cursor
        page = request({'tool': 'support_reports', 'arguments': arguments})
        if not isinstance(page, dict) or not isinstance(page.get('items'), list) or 'before' not in page:
            raise AccessCheckError('Сервер вернул неполную страницу очереди.')
        for item in page['items']:
            if not isinstance(item, dict) or item.get('workspace') != workspace or item.get('status') != status:
                raise AccessCheckError('Обращение не соответствует выбранному формату или статусу.')
            report_id = item.get('id')
            if not isinstance(report_id, str) or not report_id or report_id in seen:
                raise AccessCheckError('Проверьте идентификаторы и повторите чтение очереди.')
            seen.add(report_id)
        following = page['before']
        if following is None:
            return len(seen)
        if type(following) is not int or following < 1 or not page['items'] or (cursor is not None and following >= cursor):
            raise AccessCheckError('Сервер вернул некорректное продолжение очереди.')
        cursor = following


def inspect_access(request, workspace):
    catalog = request()
    if not isinstance(catalog, dict) or not isinstance(catalog.get('tools'), list):
        raise AccessCheckError('Сервер не вернул каталог команд.')
    names = {tool.get('name') for tool in catalog['tools'] if isinstance(tool, dict)}
    if not READ_TOOLS.issubset(names) or not all(isinstance(name, str) and name.startswith('support_') for name in names):
        raise AccessCheckError('Нужен отдельный доступ «Технический помощник по обращениям» с чтением.')
    new = count_reports(request, workspace, 'new')
    in_progress = count_reports(request, workspace, 'in_progress')
    return new, in_progress, WRITE_TOOLS.issubset(names)


def main(*, include_fest=False):
    formats = (BREW, FEST) if include_fest else (BREW,)
    provided = [os.environ[variable] for _, _, variable in formats if os.environ.get(variable)]
    if len(set(provided)) != len(provided):
        print('Для двух форматов подключён один токен. Укажите отдельный токен каждого формата.')
        return 1
    opener = build_opener(NoRedirect())
    ok = True
    for workspace, label, variable in formats:
        token = os.environ.get(variable)
        if not token:
            print(f'{label} — в текущей среде не задана переменная {variable}.')
            ok = False
            continue
        try:
            new, in_progress, can_reply = inspect_access(partial(request_api, opener, token), workspace)
        except HTTPError as error:
            print(f'{label} — сервер ответил HTTP {error.code}.')
        except (URLError, OSError):
            print(f'{label} — не удалось соединиться с рабочим API.')
        except ValueError:
            print(f'{label} — не удалось прочитать ответ API.')
        except AccessCheckError as error:
            print(f'{label} — {error}')
        else:
            rights = 'выданы' if can_reply else 'отсутствуют'
            print(f'{label} — «Новое» {new}, «В работе» {in_progress}. Права на ответы {rights}.')
            ok = ok and can_reply
            continue
        ok = False
    return 0 if ok else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--include-fest', action='store_true', help='дополнительно проверить Окта-Фест')
    sys.exit(main(include_fest=parser.parse_args().include_fest))
