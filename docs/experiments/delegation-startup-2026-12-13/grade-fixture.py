import pathlib,json,hashlib
base=pathlib.Path('/private/tmp/majorana-speed/plain-startup-live-verified');raw=json.loads((base/'result.json').read_text());responses=[]
for d in pathlib.Path('/Users/kakkoidev/.local/share/agentbox/pi/sessions').iterdir():
 if 'plain-startup-live-verified' not in d.name:continue
 for p in d.glob('*.jsonl'):
  for line in p.read_text().splitlines():
   try:
    m=json.loads(line).get('message',{})
    if m.get('role')=='toolResult' and m.get('toolName')=='agent_task':
     for c in m.get('content',[]):
      if c.get('type')=='text':responses.append(json.loads(c['text']))
   except ValueError:pass
expected=b'READY\n';child_ok=False
if len(responses)==1:
 r=responses[0].get('result',{});artifacts=r.get('artifacts',[])
 child_ok=responses[0].get('ok') is True and r.get('status')=='completed' and len(artifacts)==1 and artifacts[0].get('content')==expected.decode() and artifacts[0].get('bytes')==len(expected) and artifacts[0].get('sha256')==hashlib.sha256(expected).hexdigest()
result={**raw,'raw_fixture_passed':raw['passed'],'child_return_count':len(responses),'actual_child_artifact_passed':child_ok,'passed':raw['passed'] and child_ok}
(base/'graded-result.json').write_text(json.dumps(result,indent=2)+'\n');(base/'child-returns.json').write_text(json.dumps(responses,indent=2)+'\n');print(json.dumps(result,indent=2))
