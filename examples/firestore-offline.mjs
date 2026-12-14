import {initializeApp,deleteApp} from 'firebase/app';
import {getFirestore,disableNetwork,collection,doc,setDoc,getDocsFromCache,onSnapshot,terminate} from 'firebase/firestore';
import {ReadPilot,firestoreQuery,createDeltaList} from 'readpilot';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const app = initializeApp({projectId:'demo-readpilot'});
const db = getFirestore(app);
await disableNetwork(db);
const ref = collection(db,'services');
const write = price => setDoc(doc(ref,'item'),{price}).catch(()=>{});
write(40);
const pilot = new ReadPilot({project:'Firestore offline check', mode:'optimize', queries:{
  services:{...firestoreQuery(ref,{getDocs:getDocsFromCache,onSnapshot}),cache:true,shareListener:true}
}});
const results = await Promise.all(['Home','Menu','Offers'].map(feature=>pilot.get('services',{feature})));
assert.equal(results[0].size,1);
assert.equal(results[0],results[2]);
const update = createDeltaList();
const prices = [];
await new Promise((resolve,reject)=>{
  pilot.watch('services',s=>{
    prices.push(update(s)[0].price);
    if(prices.length===1) write(50);
    else resolve();
  },reject);
  pilot.watch('services',()=>{},reject);
});
assert.deepEqual(prices,[40,50]);
assert.equal(pilot.report().listeners,1);
assert.equal(pilot.report().subscribers,2);
console.log(JSON.stringify(pilot.report()));
await writeFile('offline.json', JSON.stringify(pilot.report()), { flag: 'wx' });
pilot.close();
await terminate(db);
await deleteApp(app);
