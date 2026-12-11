import {createPosWriterFirestoreApi} from './pos-writer-api.mjs';
import {createPosCommercialReader} from './pos-commercial-reader.mjs';
import {createCommercialPosOperation,OPERATIONS_ACTOR} from './operations.mjs';

// One composition for prepare, commit and readback. No listener, credentials,
// Firestore initialization or writer mode switch. The current executeOperation
// remains emulator-restricted; production cutover is NOT enabled here.
export function createPosCommercialApi({runtime,inventory,auth,authorizeApi,authorizeWriter,
 authorizeSession,authorizeOperation,verifyDiscounts,readPaymentEvidence,readWriterPolicy,isTimestamp}) {
 const db=runtime.db,hash=inventory.hash;
 const reader=createPosCommercialReader({db,hash,authorizeSession,verifyDiscounts,readPaymentEvidence});
 const execute=createCommercialPosOperation(runtime,{reader,authorize:authorizeOperation,readWriterPolicy});
 return createPosWriterFirestoreApi({auth,authorize:authorizeApi,authorizeWriter,execute,
  preparation:{db,projectId:db.projectId,inventory,pendingStatus:'isolated_pending',authorizeSession,readCommercialProof:reader},
  readback:{db,projectId:db.projectId,actorUid:OPERATIONS_ACTOR,hash,isTimestamp,requireCommercialProof:true}});
}
