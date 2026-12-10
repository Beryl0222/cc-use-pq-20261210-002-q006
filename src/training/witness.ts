import type { Evidence } from "../wire/bundles.js";
import type { Book } from "./book.js";
import type { Attest, Located, Witness } from "./entries.js";
import { lex } from "./fields.js";
import type { Rules } from "./policy.js";

export type WitnessStatus = "usable"|"wrong_frame"|"too_early"|"no_trial";
export type AttestStatus = "usable"|"wrong_frame"|"no_witness"|"too_early"|"same_team";

export interface CheckedAttest {
  row:Located<Attest>;
  status:AttestStatus;
}
export interface Witnessed {
  row:Located<Witness>;
  status:WitnessStatus;
  attestations:CheckedAttest[];
  state:"confirmed"|"rejected"|"pending";
  evidence:Evidence[];
}
export interface Basis {
  demo:string;
  state:"confirmed"|"rejected"|"pending"|"conflicted";
  witness:Witnessed;
}
export interface Conflict {
  station:string;
  trial:string;
  trialRevision:number;
  demos:string[];
  witnessNames:string[];
}

function trialKey(station:string,name:string) {
  return station+"/"+name;
}
function witnessKey(station:string,name:string) {
  return station+"/"+name;
}

function checkWitness(row:Located<Witness>,minute:number|undefined,frame:string|undefined,
  revision:number|undefined):WitnessStatus {
  if (frame===undefined || minute===undefined || revision===undefined) return "no_trial";
  if (row.trialRevision!==revision || row.frame!==frame) return "wrong_frame";
  if (row.minute<minute) return "too_early";
  return "usable";
}

function checkAttest(row:Located<Attest>,target:Witnessed|undefined,
  teams:ReadonlyMap<string,string>,observer:string|undefined):CheckedAttest {
  let status:AttestStatus="usable";
  if (!target || target.status!=="usable") status="no_witness";
  else if (row.witnessRevision!==target.row.revision || row.frame!==target.row.origin.sha) status="wrong_frame";
  else if (row.minute<target.row.minute) status="too_early";
  else if (observer && teams.get(observer)===teams.get(row.origin.publisher)) status="same_team";
  return {row,status};
}

export function reviewWitnesses(rules:Rules,book:Book) {
  const teams=new Map(rules.publishers.map(row=>[row.id,row.team]));
  const trials=new Map(book.trials.map(row=>[trialKey(row.station,row.name),row]));
  const witnessRows=new Map<string,Witnessed[]>();
  const detached:CheckedAttest[]=[];
  for (const row of book.witnesses) {
    const trial=trials.get(trialKey(row.station,row.trial));
    const status=checkWitness(row,trial?.minute,trial?.origin.sha,trial?.revision);
    const entry:Witnessed={row,status,attestations:[],state:"pending",
      evidence:status==="usable"?[row.origin]:[]};
    const key=witnessKey(row.station,row.name);
    const list=witnessRows.get(key)??[];
    list.push(entry);
    witnessRows.set(key,list);
  }
  const flat=[...witnessRows.values()].flat();
  for (const row of book.attestations) {
    const target=witnessRows.get(witnessKey(row.station,row.witness))?.[0];
    const observer=target && target.status==="usable"
      ? trials.get(trialKey(target.row.station,target.row.trial))?.origin.publisher : undefined;
    const result=checkAttest(row,target,teams,observer);
    if (result.status==="no_witness") {
      detached.push(result);
      continue;
    }
    target!.attestations.push(result);
  }
  const witnesses=flat.slice().sort((a,b)=>lex(a.row.station,b.row.station)||lex(a.row.name,b.row.name));
  for (const item of witnesses) {
    const usable=item.attestations.filter(attest=>attest.status==="usable");
    if (usable.some(attest=>attest.row.verdict==="reject")) item.state="rejected";
    else if (usable.some(attest=>attest.row.verdict==="accept")) item.state="confirmed";
    for (const attest of usable) item.evidence.push(attest.row.origin);
  }
  const bases=new Map<string,Basis>();
  const conflicts:Conflict[]=[];
  const claims=new Map<string,Witnessed[]>();
  for (const item of witnesses) {
    if (item.status!=="usable") continue;
    const key=trialKey(item.row.station,item.row.trial);
    const list=claims.get(key)??[];
    list.push(item);
    claims.set(key,list);
  }
  for (const [key,list] of claims) {
    const [station,trial]=key.split("/");
    const ordered=list.slice().sort((a,b)=>lex(a.row.name,b.row.name));
    const confirmed=ordered.filter(item=>item.state==="confirmed");
    const demos=[...new Set(confirmed.map(item=>item.row.demo))].sort(lex);
    if (confirmed.length>1 && demos.length>1) {
      // 同一原观察行被多份有权确认指向不同演示编号：依据自相矛盾，不作共享判定
      conflicts.push({station,trial,trialRevision:confirmed[0].row.trialRevision,
        demos,witnessNames:confirmed.map(item=>item.row.name)});
      bases.set(key,{demo:demos[0],state:"conflicted",witness:confirmed[0]});
      continue;
    }
    const chosen=confirmed[0]??ordered.find(item=>item.state==="rejected")??ordered[0];
    bases.set(key,{demo:chosen.row.demo,state:chosen.state,witness:chosen});
  }
  return {witnesses,detached,bases,conflicts};
}
export type WitnessBook=ReturnType<typeof reviewWitnesses>;

export function sharedBasis(bases:ReadonlyMap<string,Basis>,leftStation:string,leftTrial:string,
  rightStation:string,rightTrial:string) {
  const a=bases.get(trialKey(leftStation,leftTrial));
  const b=bases.get(trialKey(rightStation,rightTrial));
  return !!a && !!b && a.state==="confirmed" && b.state==="confirmed" && a.demo===b.demo;
}
