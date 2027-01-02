/** Retained native WebDriver mutation activation timing shared by managed transports. */
export const seleniumMutationActivationSource = `// APPRAISE_NATIVE_SELENIUM_MUTATION_ACTIVATION_V1
const {setTimeout:sleep}=require('node:timers/promises')
// Preserve the native initiation bound; only callback delivery can drain
// longer. No page clock, browser script, or page-controlled marker is used.
const ACTIVATION_TAIL_MS=50
const ACTIVATION_DELIVERY_DRAIN_MS=500
function beginActivation(step,context){
  if(!step?.eligible||step.invalid||step.activation||context!==step.context)throw Error('Managed native pointer activation unavailable')
  step.activation={startWall:Date.now(),startMono:performance.now()}
}
function endActivation(step,context,completed){
  const activation=step?.activation
  if(!activation||activation.endWall!==undefined||context!==step.context)throw Error('Managed native pointer activation mismatch')
  activation.endWall=Date.now()
  activation.endMono=performance.now()
  if(!completed||activation.endWall<activation.startWall||activation.endMono<activation.startMono){
    step.invalid=true
    return false
  }
  return true
}
function activationAccepts(step,event,receivedWall,receivedMono){
  const activation=step?.activation,timestamp=event?.timestamp
  if(!activation||event.context!==step.context||!Number.isSafeInteger(timestamp)||timestamp<activation.startWall||timestamp>receivedWall||
    receivedMono<activation.startMono)return false
  if(activation.endWall!==undefined&&
    (timestamp>activation.endWall+ACTIVATION_TAIL_MS||receivedMono>activation.endMono+ACTIVATION_DELIVERY_DRAIN_MS))return false
  return true
}
async function drainActivation(step,signal,shouldStop){
  if(!step?.eligible||step.activation?.endMono===undefined)return
  const deadline=step.activation.endMono+ACTIVATION_DELIVERY_DRAIN_MS
  while(!step.claimed&&!step.invalid&&!shouldStop()&&performance.now()<deadline){
    signal?.throwIfAborted()
    await sleep(Math.min(10,Math.max(1,deadline-performance.now())),undefined,{signal})
  }
}
module.exports={beginActivation,endActivation,activationAccepts,drainActivation}
`
