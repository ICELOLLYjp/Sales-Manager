import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createPosWriterRuntime } from "../../js/services/posWriterRuntime.mjs";
import { createPosWriterApi } from "./pos-writer-api.mjs";

const sale = {transactionId:"sale1", sessionId:"event1", createdByEmail:"discard@example.test", items:[{quantity:1}]};
const sort = x => Array.isArray(x) ? x.map(sort) : x && typeof x === "object" ?
  Object.fromEntries(Object.keys(x).sort().map(k => [k,sort(x[k])])) : x;
const digest = x => createHash("sha256").update(JSON.stringify(sort(x))).digest("hex");

function setup() {
  const store = new Map(), calls = [], writes = [], ids = [];
  const state = { deny: false, unavailable: false, lost: false, badReceipt: false };
  const usr = { uid:"operator1", getIdToken:async()=>"aaa.bbb.ccc" };
  const api = createPosWriterApi({
    auth:{verifyIdToken:async(token, revoked)=>{
      assert.equal(revoked,true);
      if (token !== "aaa.bbb.ccc") throw Error();
      return {uid:"operator1",email_verified:true};
    }},
    authorize:async (actor, route, data) => !state.deny && actor.uid==="operator1" &&
      ["sale1","sale2"].includes(data.transactionId ?? data.sourceId),
    prepare:async (_, input)=>{
      assert.equal(Object.hasOwn(input.native,"createdByEmail"),false);
      return {action:input.action,sourceId:input.transactionId,sessionId:input.sessionId,
        expected:{accessory:1},lines:input.action==="pos"?[{stock:"accessory",quantity:1}]:[]};
    },
    write:async (_, op, options)=>{
      writes.push([op.operationId,options.lookupOnly,op.action]);
      return {status:"committed",replayed:options.lookupOnly,operationId:op.operationId,intent:digest(op),revisions:{accessory:2}};
    },
    readSale:async (_, op)=>({transactionId:state.badReceipt?"sale2":op.sourceId,
      status:op.action==="pos"?"completed":"voided",netSales:550,currency:"JPY"})
  });
  const runtime = createPosWriterRuntime({
    getUser:()=>usr, locks:{request:async (_,opts,fn)=>fn()},
    storage:{getItem:key=>store.get(key),setItem:(key,value)=>store.set(key,value),removeItem:key=>store.delete(key)},
    newId:()=>{ids.push(1);return `op${ids.length}`;},
    request:async (path, args)=>{
      calls.push(path);
      assert.equal(args.redirect,"error");
      assert.equal(args.credentials,"same-origin");
      if (state.unavailable) return {ok:false};
      const response=await api({method:args.method,path,authorization:args.headers.Authorization,
        contentType:args.headers["Content-Type"],body:args.body});
      if (state.lost && path.endsWith("/commit")) {state.lost=false;throw Error("lost");}
      return {ok:response.status===200,json:async()=>response.body};
    }
  });
  return {runtime, api, state, calls, writes, store};
}

test("normal sale and cancellation use authenticated prepare and shared commit with native UI receipt", async()=>{
  const f=setup();
  assert.deepEqual(await f.runtime.commitQuickSale(sale),{transactionId:"sale1",status:"completed",netSales:550,currency:"JPY"});
  assert.equal((await f.runtime.voidSaleTransaction({transactionId:"sale1"})).status,"voided");
  assert.deepEqual(f.writes,[["op1",false,"pos"],["op2",false,"cancel"]]);
});

test("unknown sale remains pending and same sale receives its read-only lookup result", async()=>{
  const f=setup();f.state.lost=true;
  await assert.rejects(f.runtime.commitQuickSale(sale),/lost/);
  assert.equal(f.store.size,1);
  assert.equal((await f.runtime.commitQuickSale(sale)).transactionId,"sale1");
  assert.deepEqual(f.writes,[["op1",false,"pos"],["op1",true,"pos"]]);
});

test("incorrect receipt, rejected actor and unavailable API do not report success", async()=>{
  const f=setup();f.state.badReceipt=true;
  await assert.rejects(f.runtime.commitQuickSale(sale));
  assert.equal(f.store.size,1);
  f.state.deny=true;await assert.rejects(f.runtime.commitQuickSale(sale));
  f.state.unavailable=true;await assert.rejects(f.runtime.commitQuickSale(sale));
  assert.deepEqual(f.writes,[["op1",false,"pos"]]);
});
