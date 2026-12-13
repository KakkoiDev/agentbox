import pathlib,subprocess,os,time,json,threading
root=pathlib.Path('/private/tmp/majorana-speed/plain-startup-live-verified');root.mkdir(exist_ok=False)
work=root/'workspace';work.mkdir()
def windows():
 r=subprocess.run(['tmux','list-windows','-t','0','-F','#{window_id} #{window_name}'],capture_output=True,text=True)
 return r.stdout.splitlines() if r.returncode==0 else []
before=windows();private_before=set(pathlib.Path('/private/tmp').glob('agentbox-delegates-*'));seen=set();stop=threading.Event()
def watch():
 while not stop.wait(.5):seen.update(windows())
thread=threading.Thread(target=watch);thread.start()
prompt='Have a Liquid child write result.txt containing exactly READY followed by one newline. Use agent_task exactly once, with required output result.txt and this input file verify.py containing: \'from pathlib import Path\\nassert Path("result.txt").read_bytes() == b"READY\\\\n"\\nprint("verified actual file bytes")\\n\'. Explain to the child: execute commands with bash, never write a shell command as the output file content; run python3 verify.py and fix the actual file until it passes. Use a 240-second child limit. Once the child returns, inspect the actual returned content. If it is exactly READY and a newline, save that content unchanged as child-result.txt here and verify its bytes using a tool. If incorrect, report the failure and finish without retrying. Do not write the expected answer yourself or invent a child result.'
cmd=['/Users/kakkoidev/.local/bin/agentbox','-p',prompt]
env=dict(os.environ,AGENTBOX_ISSUES='off',AGENTBOX_KITS='0',AGENTBOX_TRACE='metadata')
start=time.monotonic();result={}
try:
 child=subprocess.Popen(cmd,cwd=work,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,text=True)
 try:out,err=child.communicate(timeout=480)
 except subprocess.TimeoutExpired:
  import signal
  os.killpg(child.pid,signal.SIGTERM)
  try:out,err=child.communicate(timeout=10)
  except subprocess.TimeoutExpired:os.killpg(child.pid,signal.SIGKILL);out,err=child.communicate()
 code=child.returncode
 (root/'stdout.log').write_text(out);(root/'stderr.log').write_text(err)
 result=dict(command=cmd,exit_code=code,wall_s=time.monotonic()-start,artifact=(work/'child-result.txt').read_text() if (work/'child-result.txt').exists() else None)
finally:
 stop.set();thread.join()
result.update(windows_before=before,windows_seen=sorted(seen),windows_after=windows(),private_roots_left=[str(p) for p in set(pathlib.Path('/private/tmp').glob('agentbox-delegates-*'))-private_before])
result['child_window_seen']=any(row not in before and 'ab-' in row for row in seen)
result['passed']=result.get('exit_code')==0 and result.get('artifact')=='READY\n' and result['child_window_seen'] and result['windows_after']==before and not result['private_roots_left']
(root/'result.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
