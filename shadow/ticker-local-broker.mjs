// The service owns the bridge. Reads neither trigger collection nor expose its storage.
export function createTickerBroker({bridge,authorize}){
 if(!bridge?.read||typeof authorize!=='function')throw Error('TICKER_BROKER_CONFIG_INVALID');
 return {async read(closeAt){
  await authorize();
  const data=bridge.read(closeAt);
  await authorize();
  return data;
 }};
}
