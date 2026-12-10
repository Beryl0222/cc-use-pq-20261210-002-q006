import { id,lex } from "../training/fields.js";
import type { Decision } from "../training/approval.js";
import type { Inspection } from "./inspect.js";

function trialSummary(entry:Decision) {
  const row=entry.row;
  return {
    station:row.station,
    channel:row.channel,
    name:row.name,
    revision:row.revision,
    receipt:row.minute,
    from:row.start,
    to:row.end,
    state:entry.status,
    provenance:row.origin,
  };
}

function eligibleReviewer(view:Inspection,station:string,observer:string) {
  const observed=view.rules.publishers.find(row=>row.id===observer);
  return view.rules.publishers.filter(row=>row.role==="reviewer" &&
    row.team!==observed?.team && row.stations.includes(station)).map(row=>row.id);
}

export function queue(view:Inspection,reviewer?:unknown) {
  const person=reviewer===undefined ? null : id(reviewer,"reviewer");
  if (person && !view.rules.publishers.some(row=>row.id===person && row.role==="reviewer")) {
    throw new Error("reviewer is not registered");
  }
  const ready=view.audit.decisions.filter(row=>row.status==="pending").flatMap(row=>{
    const reviewers=eligibleReviewer(view,row.row.station,row.row.origin.publisher);
    return person && !reviewers.includes(person) ? [] : [{
      ...trialSummary(row),
      eligibleReviewers:reviewers,
      blockedBy:row.checks.map(item=>({receipt:item.row.minute,status:item.status,origin:item.row.origin})),
    }];
  });
  ready.sort((a,b)=>a.from-b.from||a.receipt-b.receipt||lex(a.station,b.station)||lex(a.name,b.name));
  const received=view.audit.detached.filter(item=>!person || item.row.origin.publisher===person)
    .map(item=>({station:item.row.station,name:item.row.name,trial:item.row.trial,origin:item.row.origin}));
  return {cutoff:view.asked.cutoff,reviewer:person,queue:ready,unmatchedReviews:received};
}

export function receipt(view:Inspection,which:unknown) {
  const who=id(which,"publisher");
  const publisher=view.rules.publishers.find(row=>row.id===who);
  if (!publisher) throw new Error("unknown publisher");
  const inScope=new Set(publisher.stations);
  const recent=view.book.decisions.filter(row=>row.origin.publisher===who);
  const present=view.audit.decisions.filter(row=>
    inScope.has(row.row.station) && row.row.origin.publisher===who).map(trialSummary);
  const ownChecks=view.audit.decisions.flatMap(entry=>entry.checks
    .filter(row=>row.row.origin.publisher===who).map(row=>({trial:row.row.trial,status:row.status,
      verdict:row.row.verdict,station:row.row.station,origin:row.row.origin})));
  return {
    cutoff:view.asked.cutoff,
    publisher:who,
    role:publisher.role,
    packs:view.book.sources.filter(row=>row.issuer===who),
    submitted:present,
    ownChecks,
    decisions:recent.map(({prior,...item})=>item),
  };
}

export function reconcile(view:Inspection,which:unknown) {
  const who=id(which,"publisher");
  const publisher=view.rules.publishers.find(row=>row.id===who);
  if (!publisher) throw new Error("unknown publisher");
  const inScope=new Set(publisher.stations);
  const packs=view.book.sources
    .filter(row=>row.issuer===who)
    .map(row=>({bundle:row.code,file:row.file,from:row.from,to:row.to,sha:row.sha,
      intake:row.status}))
    .sort((a,b)=>lex(a.file,b.file)||a.from-b.from);
  const trials=view.audit.decisions
    .filter(row=>inScope.has(row.row.station) && row.row.origin.publisher===who)
    .map(entry=>({
      kind:"trial" as const,station:entry.row.station,channel:entry.row.channel,
      name:entry.row.name,revision:entry.row.revision,adopted:entry.status==="eligible",
      state:entry.status,origin:entry.row.origin,
    }));
  const witnesses=view.witnessBook.witnesses
    .filter(row=>inScope.has(row.row.station) && row.row.origin.publisher===who)
    .map(item=>{
      const basis=view.witnessBook.bases.get(item.row.station+"/"+item.row.trial);
      return {
        kind:"witness" as const,station:item.row.station,name:item.row.name,
        revision:item.row.revision,trial:item.row.trial,trialRevision:item.row.trialRevision,
        demo:item.row.demo,state:item.status as string,
        basisState:basis?basis.state:null,
        adopted:basis?.state==="confirmed",
        attestations:item.attestations
          .filter(attest=>attest.row.origin.publisher===who)
          .map(attest=>({name:attest.row.name,revision:attest.row.revision,
            verdict:attest.row.verdict,state:attest.status,origin:attest.row.origin})),
        origin:item.row.origin,
      };
    });
  const ownAttestations=view.witnessBook.witnesses.flatMap(item=>
    item.attestations.filter(attest=>attest.row.origin.publisher===who).map(attest=>({
      kind:"attest" as const,station:attest.row.station,name:attest.row.name,
      revision:attest.row.revision,witness:attest.row.witness,
      witnessRevision:attest.row.witnessRevision,verdict:attest.row.verdict,
      state:attest.status,origin:attest.row.origin,
    })));
  const records=[...trials,...witnesses,...ownAttestations]
    .sort((a,b)=>lex(a.station,b.station)||lex(a.kind,b.kind)||lex(a.name,b.name));
  const ownNames=new Set(witnesses.map(item=>item.name));
  // 冲突只回报本方自己的单号与演示编号，绝不列出对方的标识
  const basisConflicts=view.witnessBook.conflicts.flatMap(conflict=>{
    const mine=view.witnessBook.witnesses
      .filter(item=>item.row.station===conflict.station && item.row.trial===conflict.trial &&
        ownNames.has(item.row.name))
      .map(item=>({witness:item.row.name,demo:item.row.demo}));
    return mine.map(item=>({station:conflict.station,trial:conflict.trial,
      trialRevision:conflict.trialRevision,state:"conflicted" as const,...item}));
  });
  return {
    cutoff:view.asked.cutoff,
    publisher:who,
    role:publisher.role,
    packs,
    records,
    basisConflicts,
  };
}
