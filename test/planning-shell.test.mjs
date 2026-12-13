import {test} from 'node:test';import assert from 'node:assert/strict';
import {discoveryCommand} from '../lib/planning-shell.mjs';
test('discovery supports compound reads without opening a write or execution escape',()=>{
 for(const s of ['echo hi','pwd && ls -la','cat README.md 2>/dev/null | head -5','ls missing 2>&1; echo "---"'])assert.equal(discoveryCommand(s),true,s);
 for(const s of ['echo hi > app.py','cat $(touch x)','rg --pre=sh x','ls; touch x','printf -v X hi','ls &','ls &&','ls\ntouch x','echo `touch x`','env ls','cat < x'])assert.equal(discoveryCommand(s),false,s);
});
