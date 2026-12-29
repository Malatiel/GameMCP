// Only retry a read. Never wrap a hover, a tab selection, or a transfer here.
// The host distinguishes a transient blur from a moved/replaced/closed window.
export function inventoryFocus({check,wait,reset},now=Date.now){
  let spent=0,pauses=0;
  const budget=2000;
  async function recover(error){
    if(error?.code!=="GAME_MCP_BLUR")throw error;
    reset?.();
    pauses++;
    let consecutive=0;
    while(spent<budget){
      const start=now(),delay=Math.min(75,budget-spent);
      await wait(delay);
      spent+=Math.max(delay,now()-start);
      if(spent>budget)break;
      try{
        check();
        if(++consecutive===2)return;
      }catch(next){
        if(next?.code!=="GAME_MCP_BLUR")throw next;
        consecutive=0;
      }
    }
    throw Error("Focus did not return. Inspect again.");
  }
  async function read(first,refresh=first){
    try{check();return await first()}
    catch(error){await recover(error)}
    check();
    return refresh();
  }
  return {read,stats:()=>pauses?{focusPauses:pauses,focusWaitMs:spent}:{}};
}
