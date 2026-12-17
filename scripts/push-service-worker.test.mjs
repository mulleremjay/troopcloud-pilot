import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source=readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const oldEndpoint='https://push.example.invalid/expired';
const renewed={endpoint:'https://push.example.invalid/renewed',keys:{auth:'auth',p256dh:'p256dh'}};

function fixture({publicKey='public-key',status=200}={}){
  const listeners=new Map(),calls=[],options=[];
  const self={
    addEventListener:(type,listener)=>listeners.set(type,listener),
    registration:{pushManager:{async subscribe(input){
      options.push(input);
      return {toJSON:()=>renewed};
    }}}
  };
  runInNewContext(source,{self,fetch:async (path,init)=>{
    calls.push({path,...init});
    return Response.json(path==='/api/push/status'?{publicKey}:{ok:true},{status});
  }});
  function change(oldSubscription){
    let renewal;
    listeners.get('pushsubscriptionchange')({oldSubscription,waitUntil:work=>{renewal=work}});
    assert.ok(renewal,'the service worker keeps the renewal alive');
    return renewal;
  }
  return {change,calls,options};
}

test('push subscription change reuses the previous key and submits the old endpoint',async ()=>{
  const {change,calls,options}=fixture();
  const applicationServerKey=new Uint8Array([1,2,3]).buffer;
  await change({endpoint:oldEndpoint,options:{applicationServerKey}});
  assert.deepEqual(options.map(option=>({...option})),[{userVisibleOnly:true,applicationServerKey}]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,'/api/push/subscribe');
  assert.equal(calls[0].method,'POST');
  assert.equal(calls[0].credentials,'same-origin');
  assert.deepEqual(JSON.parse(calls[0].body),{...renewed,oldEndpoint});
});

test('push subscription change fetches the public key when the previous key is missing',async ()=>{
  const {change,calls,options}=fixture();
  await change({endpoint:oldEndpoint});
  assert.deepEqual(calls.map(({path,credentials})=>[path,credentials]),[
    ['/api/push/status','same-origin'],['/api/push/subscribe','same-origin']
  ]);
  assert.equal(options[0].applicationServerKey,'public-key');
  assert.equal(JSON.parse(calls[1].body).oldEndpoint,oldEndpoint);
});

test('push subscription change can run without an old subscription or a live session',async ()=>{
  const active=fixture();
  await active.change(null);
  assert.equal(JSON.parse(active.calls[1].body).oldEndpoint,'');
  const signedOut=fixture({status:401});
  await signedOut.change(null);
  assert.equal(signedOut.calls.length,1);
  assert.equal(signedOut.options.length,0);
});
