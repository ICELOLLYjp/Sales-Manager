import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createStockWriterTransactionService} from '../../js/services/stockWriterTransactionService.mjs';
import {createPosWriterEndpoint} from './pos-writer-endpoint.mjs';

const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const receipt = operation => ({
  status: 'committed', replayed: false, operationId: operation.operationId,
  intent: createHash('sha256').update(JSON.stringify(canonical(operation))).digest('hex'),
  revisions: Object.fromEntries(Object.entries(operation.expected).map(([key, value]) => [key, value + 1]))
});
const input = {transactionId:'sale-1',sessionId:'session-1',items:[{quantity:500}],orderDiscount:999};

function fixture(overrides={}) {
  let serial = Promise.resolve(), sequence = 0;
  const map = new Map(), calls = [], resolutions = [];
  const settings = {
    key: 'candidate',
    locks: {request: (name, options, callback) => {
      assert.equal(name,'icelolly-pos:candidate');
      assert.equal(options.mode,'exclusive');
      const result = serial.then(callback);
      serial = result.catch(()=>{});
      return result;
    }},
    storage: {getItem: key => map.get(key), setItem: (key,value) => map.set(key,value), removeItem: key => map.delete(key)},
    newId: () => `operation-${++sequence}`,
    resolve: async query => {
      resolutions.push(query);
      return {sourceId:query.transactionId,action:query.action,sessionId:query.sessionId,
        expected:{accessory:1},lines:query.action==='pos'
          ? [{stock:'accessory',sku:{designId:'sample',quantityField:'piercing'},quantity:1,expectedQuantity:4}] : []};
    },
    transport: async (operation, options) => {
      calls.push({operation,options});
      return receipt(operation);
    },
    ...overrides
  };
  return {settings,calls,resolutions,service:createStockWriterTransactionService(settings)};
}

test('POS sale and void submit only the server projection and return validated writer receipts',async()=>{
  const f=fixture();
  assert.equal((await f.service.commitQuickSale(input)).status,'committed');
  assert.equal((await f.service.voidSaleTransaction({transactionId:'sale-1'})).status,'committed');
  assert.deepEqual(f.resolutions,[{action:'pos',transactionId:'sale-1',sessionId:'session-1'},{action:'cancel',transactionId:'sale-1'}]);
  assert.equal(f.calls[0].operation.lines[0].quantity,1);
  assert.deepEqual(f.calls[1].operation.lines,[]);
  assert.equal(f.service.pending(),null);
});

test('mismatched trusted sale or session and missing ID send nothing',async()=>{
  const f=fixture({resolve:async()=>({action:'pos',sourceId:'sale-1',sessionId:'other',expected:{accessory:1},lines:[{}]})});
  await assert.rejects(f.service.commitQuickSale(input),/projection-mismatch/);
  await assert.rejects(f.service.commitQuickSale({sessionId:'session-1'}),/sale-id-required/);
  assert.equal(f.calls.length,0);
});

test('an unresolved sale is looked up without sending or resolving a later void',async()=>{
  const f=fixture();
  const seen=[];
  const settings={...f.settings,transport:async(operation,{lookupOnly})=>{
    seen.push({operation,lookupOnly});
    if (!lookupOnly) throw Error('ack lost');
    return {...receipt(operation),replayed:true};
  }};
  await assert.rejects(createStockWriterTransactionService(settings).commitQuickSale(input),/ack lost/);
  const reloaded=createStockWriterTransactionService(settings);
  const previous=await reloaded.voidSaleTransaction({transactionId:'other-sale'});
  assert.equal(previous.status,'existing-operation');
  assert.equal(previous.sourceId,'sale-1');
  assert.deepEqual(seen.map(x=>[x.operation.operationId,x.lookupOnly]),[['operation-1',false],['operation-1',true]]);
  assert.equal(f.resolutions.length,1);
});

test('failed, discarded, substituted or corrupt pending storage never submits',async()=>{
  for (const mode of ['throw','discard','replace','corrupt']) {
    const f=fixture();
    const storage=f.settings.storage;
    const service=createStockWriterTransactionService({...f.settings,storage:{...storage,setItem:(key,value)=>{
      if (mode==='throw') throw Error('write denied');
      if (mode==='replace') storage.setItem(key,value.replace('operation-1','other-id'));
      if (mode==='corrupt') storage.setItem(key,'{');
    }}});
    await assert.rejects(service.commitQuickSale(input));
    assert.equal(f.calls.length,0,mode);
  }
});

test('authenticated POS endpoint forwards only sale operations to the common writer',async()=>{
  const f=fixture(), writes=[];
  const endpoint=createPosWriterEndpoint({
    authorize: async (credential,operation) => {
      const allowed=credential==='pos-session' && operation.sourceId==='sale-1';
      operation.sourceId='discard-authorizer-mutation';
      return allowed ? 'writer-token' : null;
    },
    execute: async (token, operation, options)=>{
      writes.push({token,operation,options});
      return receipt(operation);
    }
  });
  const service=createStockWriterTransactionService({...f.settings,
    transport:(operation,options)=>endpoint('pos-session',operation,options)});
  assert.equal((await service.commitQuickSale(input)).status,'committed');
  assert.equal(writes[0].token,'writer-token');
  assert.equal(writes[0].operation.sourceId,'sale-1');
  await assert.rejects(endpoint('pos-session',{action:'manual',sourceId:'sale-1'},{lookupOnly:false}),/denied/);
  await assert.rejects(endpoint('another-session',{action:'cancel',sourceId:'sale-1'},{lookupOnly:true}),/denied/);
  assert.equal(writes.length,1);
});
