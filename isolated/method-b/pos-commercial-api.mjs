import {createPosWriterFirestoreApi} from './pos-writer-api.mjs';
import {createReceivedPayment} from './pos-received.mjs';
import {FieldValue} from 'firebase-admin/firestore';
import {createPosCommercialReader,createPosPricingReader} from './pos-commercial-reader.mjs';
import {createNativeStage} from './pos-native-stage.mjs';
import {createCommercialPosOperation,createExistingPosOperation,OPERATIONS_ACTOR} from './operations.mjs';
import {createPosStaffAuthorizer,createPosDiscountVerifier,createPosStripeEvidenceReader} from './pos-native-business.mjs';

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

// Mount in the existing authenticated server only after coordinated cutover.
// It does not initialize an Admin app, expose a public function or change modes.
export function createExistingPosApi({runtime,inventory,projectId,actorUid,pendingStatus,
 authorizeWriter,readAllowedEmails,readWriterPolicy,stripe,accountId,livemode,isTimestamp}) {
 const db=runtime.db,hash=inventory.hash;
 const staff=createPosStaffAuthorizer({auth:runtime.auth,readAllowedEmails});
 const authorizeSession=async(p,id,s)=>s.status==='open'&&await staff(p);
 const verifyDiscounts=createPosDiscountVerifier({authorizeStaff:staff});
 const pricing=createPosPricingReader({db,hash,authorizeSession,verifyDiscounts});
 const payment=createReceivedPayment({db,hash,staff,policy:readWriterPolicy,pendingStatus,projectId,
  stage:createNativeStage({db,inventory,pricing,pendingStatus,hash}),
  serverTimestamp:()=>FieldValue.serverTimestamp(),stripeReader:createPosStripeEvidenceReader({db,stripe,accountId,livemode,hash})});
 const reader=createPosCommercialReader({db,hash,authorizeSession,verifyDiscounts,
  readPaymentEvidence:payment.read});
 const execute=createExistingPosOperation(runtime,{projectId,actorUid,pendingStatus,reader,authorize:staff,readWriterPolicy});
 return createPosWriterFirestoreApi({auth:runtime.auth,authorize:staff,authorizeWriter,execute,confirmReceipt:payment.confirm,
  preparation:{db,projectId,inventory,pendingStatus,authorizeSession,readCommercialProof:reader},
  readback:{db,projectId,actorUid,hash,isTimestamp,requireCommercialProof:true,requireNativePayment:true}});
}
