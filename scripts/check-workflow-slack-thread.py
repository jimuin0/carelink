# GitHub Actions の Slack 通知（deploy-watch / mutation-l4）のスレッド指定とログの無害化を模擬送信で確かめる。
# 使い方: python3 -I scripts/check-workflow-slack-thread.py .github/workflows/<名前>.yml
import re,sys,json,os,io,textwrap,urllib.request,subprocess
f=sys.argv[1]; s=open(f).read()
m=re.search(r"python3 <<'?PY'?\n(.*?)\n *PY\n",s,re.S); code=textwrap.dedent(m.group(1))
def run(env,resp):
    sent=[]
    class R(io.BytesIO):
        def __enter__(s):return s
        def __exit__(s,*a):pass
    def fake(req,timeout=0):
        sent.append(json.loads(req.data)); return R(json.dumps(resp.pop(0)).encode())
    urllib.request.urlopen=fake
    base={'SLACK_BOT_TOKEN':'x','SLACK_DEFAULT_CHANNEL':'C0A8QP9QA9F','DEPLOY_SHA':'abcdef1234','RUN_URL':'u','EMOJI':'e','LEVEL':'l','STATUS_CODE':'200','STATUS':'ok'}
    base.update(env); os.environ.clear(); os.environ.update(base)
    out=io.StringIO(); so=sys.stdout; sys.stdout=out
    try: exec(code,{})
    except SystemExit: pass
    finally: sys.stdout=so
    return [p.get('thread_ts') for p in sent], out.getvalue()
ok={'ok':True}
cases=[({},'1797150589.437229'),({'SLACK_THREAD_TS':''},'1797150589.437229'),({'SLACK_THREAD_TS':'1700000000.123456'},'1700000000.123456'),({'SLACK_THREAD_TS':'1700000000.1'},None),({'SLACK_THREAD_TS':'1700000000.123456\nX=1'},None),({'SLACK_THREAD_TS':'abc'},None)]
fail=0
for env,exp in cases:
    ts,_=run(env,[ok]); r=ts[0]
    if r!=exp: fail=1; print('NG',env,r)
ts,o=run({},[{'ok':False,'error':'x<script>$(id)'}]);
if '<' in o or '$' in o or 'script' not in o: fail=1; print('NG log',o)
ts,_=run({},[{'ok':False,'error':'thread_not_found'},ok])
if ts!=['1797150589.437229',None]: fail=1; print('NG retry',ts)
print(f,'FAIL' if fail else 'PASS'); sys.exit(fail)
