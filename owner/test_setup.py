"""Run the owner helper against an isolated GitHub CLI fixture. No keystore is used."""
from pathlib import Path
import json, os, subprocess, tempfile, unittest
ROOT = Path(__file__).resolve().parent
HEAD = "4fc3c1e6a8f8016b4456f222ba51e5b5ae791699"
PIN = "fe315aeb41d54d5f85c83d1208588b674bf7c0d9917abcdb25abfce89e38c5d9"
MOCK = r'''#!/usr/bin/env python3
import json,os,subprocess,sys
from pathlib import Path
p=Path(os.environ["FIXTURE_STATE"]); d=json.loads(p.read_text()); args=sys.argv[1:]
assert args[0]=='api' and not os.environ.get('GH_TOKEN')
q=args[args.index('--jq')+1]
base='repos/Okta-Desk/Okta-Desk-Android-Signer'
endpoint=next(x for x in args if x.startswith(('user','repos/')))
route=endpoint.removeprefix(base).split('?')[0]
if '--method' in args:
 assert args[args.index('--method')+1]=='POST' and endpoint==base+'/rulesets'
 assert not d.get('rule')
 d['rule']={**json.load(sys.stdin),'id':77}; d['writes']+=1; p.write_text(json.dumps(d))
 v=d['rule']
elif route=='user': v={'id':d['owner']}
elif route.startswith('user/memberships/'): v={'state':'active','role':'admin'}
elif route=='/commits/main': v={'sha':d['sha']}
elif route.startswith('/compare/'): v={'status':'ahead','total_commits':1,'files':[{'filename':item,'status':'modified'} for item in d['changed']]}
elif route=='/environments/android-signing': v={'can_admins_bypass':False,'deployment_branch_policy':{'custom_branch_policies':True},'protection_rules':[{'type':'required_reviewers','reviewers':[{'type':'User','reviewer':{'id':360002955}}]}]}
elif route.endswith('/deployment-branch-policies'): v={'total_count':1,'branch_policies':[{'type':'branch','name':'main'}]}
elif route=='/rulesets': v=[d['rule']] if d.get('rule') else []
elif route=='/rulesets/77': v=d['rule']
elif route=='/rules/branches/main': v=d['rule']['rules']
elif route=='/branches/main': v={'protected':bool(d.get('rule'))}
elif route=='/contents/requesters.json': v=d['operators']
elif route.endswith('/variables'): v={'variables':[{'name':'OKTA_MOBILE_CERT_SHA256','value':d['pin']}]}
elif route.endswith('/secrets'): v={'secrets':[{'name':n} for n in ('OKTA_MOBILE_KEYSTORE_B64','OKTA_MOBILE_KEYSTORE_PASSWORD')]}
else: raise Exception(route)
subprocess.run(['jq','-r',q],input=json.dumps(v),text=True,check=True)
'''
class Setup(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        gh=self.root/'gh';gh.write_text(MOCK);gh.chmod(0o755)
        self.state={'writes':0,'owner':360002955,'sha':HEAD,'changed':[],'operators':{},'pin':PIN}
    def call(self):
        state=self.root/'state';state.write_text(json.dumps(self.state))
        result=subprocess.run(['java',str(ROOT/'OwnerSignerSetup.java')],capture_output=True,text=True,
             env={**os.environ,'PATH':str(self.root)+os.pathsep+os.environ['PATH'],'FIXTURE_STATE':str(state),'GH_TOKEN':'not-a-real-token'})
        self.state=json.loads(state.read_text())
        return result
    def test_protection_is_additive_idempotent_and_does_not_enroll_shared_account(self):
        first=self.call();self.assertEqual(first.returncode,0,first.stderr)
        self.assertIn('OKTA_SIGNER_MAIN_PROTECTED',first.stdout);self.assertIn('WAITING_FOR_REQUESTER',first.stdout)
        self.assertEqual(self.call().returncode,0);self.assertEqual(self.state['writes'],1)
        self.state['operators']={'codex':360002955}
        self.assertNotEqual(self.call().returncode,0)
    def test_unchanged_signer_after_two_independent_requesters_are_registered(self):
        self.state.update(sha='a'*40,changed=['requesters.json'],operators={'codex':12,'kimi':37})
        ret=self.call();self.assertEqual(ret.returncode,0,ret.stderr);self.assertIn('FIELDS_PRESENT',ret.stdout)
    def test_unreviewed_workflow_or_wrong_owner_holds_setup(self):
        self.state.update(sha='c'*40,changed=['.github/workflows/sign-mobile.yml'])
        self.assertNotEqual(self.call().returncode,0);self.assertEqual(self.state['writes'],0)
        self.state.update(sha=HEAD,owner=123)
        self.assertNotEqual(self.call().returncode,0);self.assertEqual(self.state['writes'],0)
    def test_existing_bypass_is_not_accepted_or_overwritten(self):
        self.assertEqual(self.call().returncode,0)
        self.state['rule']['bypass_actors']=[{'actor_type':'Integration','actor_id':12}]
        self.assertNotEqual(self.call().returncode,0);self.assertEqual(self.state['writes'],1)
if __name__=='__main__': unittest.main()
