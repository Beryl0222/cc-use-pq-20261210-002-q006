import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "../src/reports/inspect.js";
import { reconcile } from "../src/reports/handoff.js";
import { reserves } from "../src/reports/reserve.js";
import { attest,cancel,check,parse,query,rule,sample,sheet,run,witness } from "./example.js";

const hillOne=run("HillOne","Hill","H1",0,35);
const hillTwo=run("HillTwo","Hill","H2",5,25);
const hillThree=run("HillThree","Hill","H3",18,35);
const riverOne=run("RiverOne","River","R1",0,45);
const riverTwo=run("RiverTwo","River","R2",12,45);

function pairLanes(view:ReturnType<typeof inspect>,station:string) {
  return view.stations.find(row=>row.station===station)!.pairs
    .map(pair=>[pair.left,pair.right].sort().join());
}

test("mutual witness claims that lack an authorised confirmation stay pending and never change coverage",()=>{
  const files=sample();
  const baseline=inspect(rule,files,query);
  const pending=inspect(rule,[...files,
    parse("w1",sheet("East","W1",20,[witness("Claim1",hillOne,"DemoX")])),
    parse("w2",sheet("North","W2",21,[witness("Claim2",hillTwo,"DemoX")])),
  ],query);
  assert.deepEqual(pending.witnessBook.witnesses.map(row=>row.state),["pending","pending"]);
  assert.equal(pending.witnessBook.conflicts.length,0);
  assert.deepEqual(pending.overall.best,baseline.overall.best);
  assert.deepEqual(pairLanes(pending,"Hill"),pairLanes(baseline,"Hill"));
});

test("a confirmed shared demonstration cannot back two independent lanes while other demonstrations still cover the scale",()=>{
  const files=sample();
  const claim1=witness("Claim1",hillOne,"DemoX");
  const claim2=witness("Claim2",hillTwo,"DemoX");
  const confirmed=inspect(rule,[...files,
    parse("w1",sheet("East","W1",20,[claim1])),
    parse("w2",sheet("North","W2",21,[claim2])),
    parse("a1",sheet("Check","A1",22,[attest("Sign1",claim1),attest("Sign2",claim2)])),
  ],query);
  assert.deepEqual(confirmed.witnessBook.witnesses.map(row=>row.state),["confirmed","confirmed"]);
  const lanes=pairLanes(confirmed,"Hill");
  assert.ok(!lanes.includes("H1,H2"),"shared-demo lanes must not pair: "+lanes);
  // H1/H2 is blocked; only H1/H3 (18-35) keeps the station, so the line window shrinks
  assert.deepEqual(confirmed.overall.best,{start:18,end:35});
  const choices=reserves(confirmed,query).stations.find(row=>row.station==="Hill")!
    .segments.find(segment=>segment.start<=22&&segment.end>22)!.choices.map(choice=>choice.lanes.join());
  assert.ok(choices.includes("H1,H3")&&!choices.includes("H1,H2"));
});

test("removing the independent lane leaves the shared-demo station without any issuable window",()=>{
  const claim1=witness("Claim1",hillOne,"DemoX");
  const claim2=witness("Claim2",hillTwo,"DemoX");
  const files=[
    parse("east",sheet("East","GroupE",10,[hillOne])),
    parse("north",sheet("North","GroupN",12,[hillTwo])),
    parse("signed",sheet("Check","Final",15,[check("Review0",hillOne),check("Review1",hillTwo)])),
    parse("w1",sheet("East","W1",20,[claim1])),
    parse("w2",sheet("North","W2",21,[claim2])),
    parse("a1",sheet("Check","A1",22,[attest("Sign1",claim1),attest("Sign2",claim2)])),
  ];
  assert.equal(inspect(rule,files,query).overall.best,null);
});

test("identical channel numbers do not merge two real demonstrations with different demo identifiers",()=>{
  const morning=run("HillOne","Hill","H1",0,12);
  const afternoon=run("HillOne","Hill","H1",30,45,2);
  const other=run("HillThree","Hill","H3",30,45);
  const claim1=witness("MorningClaim",afternoon,"DemoMorning");
  const claim3=witness("AfternoonClaim",other,"DemoAfternoon");
  const data=[
    parse("east",sheet("East","GroupE",10,[morning])),
    parse("south",sheet("South","GroupS",13,[other])),
    parse("signed",sheet("Check","Final",15,[check("Review0",morning),check("Review2",other)])),
    parse("amend",sheet("East","Amend",17,[afternoon])),
    parse("renew",sheet("Check","Renew",18,[check("Review0",afternoon,undefined,2)])),
    parse("w1",sheet("East","W1",20,[claim1])),
    parse("w3",sheet("South","W3",21,[claim3])),
    parse("a1",sheet("Check","A1",22,[attest("Sign1",claim1),attest("Sign3",claim3)])),
  ];
  const view=inspect(rule,data,query);
  assert.deepEqual(view.witnessBook.bases.get("Hill/HillOne")?.demo,"DemoMorning");
  assert.deepEqual(view.witnessBook.bases.get("Hill/HillThree")?.demo,"DemoAfternoon");
  assert.ok(pairLanes(view,"Hill").includes("H1,H3"),
    "different demonstrations remain independent even when channels repeat");
});

test("attestation authority, rejection and exact-frame checks decide the confirmation state",()=>{
  const files=sample();
  const claim1=witness("Claim1",hillOne,"DemoX");
  const claim2=witness("Claim2",hillTwo,"DemoX");
  const sameTeam=inspect(rule,[...files,
    parse("w1",sheet("East","W1",20,[claim1])),
    parse("p1",sheet("Partner","P1",22,[attest("PartnerSign",claim1)])),
  ],query);
  const first=sameTeam.witnessBook.witnesses.find(row=>row.row.name==="Claim1")!;
  assert.equal(first.attestations[0].status,"same_team");
  assert.equal(first.state,"pending");
  const rejected=inspect(rule,[...files,
    parse("w1",sheet("East","W1",20,[claim1])),
    parse("w2",sheet("North","W2",21,[claim2])),
    parse("a1",sheet("Check","A1",22,[attest("Sign1",claim1,"reject"),attest("Sign2",claim2)])),
  ],query);
  assert.deepEqual(rejected.witnessBook.witnesses.map(row=>row.state),["rejected","confirmed"]);
  assert.ok(pairLanes(rejected,"Hill").includes("H1,H2"),"a rejected basis must not block pairing");
  const wrong=inspect(rule,[...files,
    parse("w1",sheet("East","W1",20,[claim1])),
    parse("a1",sheet("Check","A1",22,[attest("Sign1",witness("Claim1",hillOne,"Other"))])),
  ],query);
  assert.equal(wrong.witnessBook.witnesses[0].attestations[0].status,"wrong_frame");
  const ghost=inspect(rule,[...files,
    parse("ag",sheet("Check","Ag",23,[attest("Ghost",
      witness("Missing",hillThree,"DemoX","x",1,"0".repeat(64)))])),
  ],query);
  assert.equal(ghost.witnessBook.detached[0].status,"no_witness");
});

test("competing confirmed demonstrations for one observation are conflicted and never remove a pair",()=>{
  const files=sample();
  const versionX=witness("ClaimX",hillOne,"DemoX");
  const versionY=witness("ClaimY",hillOne,"DemoY");
  const view=inspect(rule,[...files,
    parse("wx",sheet("East","Wx",20,[versionX])),
    parse("wy",sheet("East","Wy",21,[versionY])),
    parse("ax",sheet("Check","Ax",22,[attest("SignX",versionX),attest("SignY",versionY)])),
  ],query);
  assert.deepEqual(view.witnessBook.conflicts.map(row=>row.demos),[["DemoX","DemoY"]]);
  assert.equal(view.witnessBook.bases.get("Hill/HillOne")?.state,"conflicted");
  assert.ok(pairLanes(view,"Hill").includes("H1,H2"),"a conflicted basis cannot claim a shared demonstration");
  // the conflict slip exposes only the publisher's own witness and demo, never the competitor's
  const slip=reconcile(view,"East");
  assert.deepEqual(slip.basisConflicts.map(row=>[row.witness,row.demo]).sort(),
    [["ClaimX","DemoX"],["ClaimY","DemoY"]]);
});

test("reconciliation slips only reveal the publisher's own numbers, ranges and decisions",()=>{
  const files=sample();
  const claim1=witness("Claim1",hillOne,"DemoX");
  const claim2=witness("Claim2",hillTwo,"DemoX");
  const docs=[...files,
    parse("w1",sheet("East","W1",20,[claim1])),
    parse("w2",sheet("North","W2",21,[claim2])),
    parse("a1",sheet("Check","A1",22,[attest("Sign1",claim1),attest("Sign2",claim2)])),
  ];
  const view=inspect(rule,docs,query);
  const east=reconcile(view,"East");
  const north=reconcile(view,"North");
  assert.ok(east.records.some(row=>row.kind==="witness"&&row.adopted===true&&row.demo==="DemoX"));
  assert.ok(east.packs.every(pack=>/^[0-9a-f]{64}$/.test(pack.sha)&&pack.to>pack.from));
  const hidden=JSON.stringify(east);
  assert.ok(!hidden.includes("Claim2")&&!hidden.includes("W2")&&!hidden.includes("Sign2"),
    "the other group's notes and retrievable ranges must never appear");
  assert.ok(!JSON.stringify(north).includes("Claim1")&&!JSON.stringify(north).includes("W1"));
  // a later resubmission keeps every slip self-contained
  const again=reconcile(inspect(rule,docs,query),"East");
  assert.ok(!JSON.stringify(again).includes("Claim2"));
  assert.throws(()=>reconcile(view,"Nobody"),/unknown publisher/);
});

test("withdrawing a witness or its attestation returns the shared-basis block to independent",()=>{
  const files=sample();
  const claim1=witness("Claim1",hillOne,"DemoX");
  const claim2=witness("Claim2",hillTwo,"DemoX");
  const base=[...files,
    parse("w1",sheet("East","W1",20,[claim1])),
    parse("w2",sheet("North","W2",21,[claim2])),
    parse("a1",sheet("Check","A1",22,[attest("Sign1",claim1),attest("Sign2",claim2)])),
  ];
  const confirmed=inspect(rule,base,query);
  assert.ok(!pairLanes(confirmed,"Hill").includes("H1,H2"));
  const witnessGone=inspect(rule,[...base,
    parse("cw",sheet("East","CW",23,[cancel("witness","Claim1","Hill")]))],query);
  assert.equal(witnessGone.book.witnesses.some(row=>row.name==="Claim1"),false);
  assert.ok(pairLanes(witnessGone,"Hill").includes("H1,H2"));
  const attestGone=inspect(rule,[...base,
    parse("ca",sheet("Check","CA",23,[cancel("attest","Sign1","Hill")]))],query);
  const back=attestGone.witnessBook.witnesses.find(row=>row.row.name==="Claim1");
  assert.equal(back?.state,"pending");
  assert.ok(pairLanes(attestGone,"Hill").includes("H1,H2"));
});

test("a two-lane station loses its only pair once both lanes are confirmed as one demonstration",()=>{
  const narrow=structuredClone(rule);
  narrow.stations=[{id:"Post",label:"双岗台",channels:[
    {id:"P1",household:"Red",observer:"East"},
    {id:"P2",household:"Blue",observer:"North"},
  ]}];
  narrow.publishers=[
    {id:"East",role:"observer",team:"Amber",stations:["Post"]},
    {id:"North",role:"observer",team:"Night",stations:["Post"]},
    {id:"Check",role:"reviewer",team:"Review",stations:["Post"]},
  ];
  const t1=run("PostOne","Post","P1",10,40);
  const t2=run("PostTwo","Post","P2",10,40);
  const c1=witness("PostClaim1",t1,"DemoSame");
  const c2=witness("PostClaim2",t2,"DemoSame");
  const before=inspect(narrow,[
    parse("e",sheet("East","E",10,[t1])),
    parse("n",sheet("North","N",11,[t2])),
    parse("r",sheet("Check","R",12,[check("K1",t1),check("K2",t2)])),
    parse("we",sheet("East","WE",13,[c1])),
    parse("wn",sheet("North","WN",14,[c2])),
  ],query);
  assert.deepEqual(pairLanes(before,"Post"),["P1,P2"]);
  const after=inspect(narrow,[
    parse("e",sheet("East","E",10,[t1])),
    parse("n",sheet("North","N",11,[t2])),
    parse("r",sheet("Check","R",12,[check("K1",t1),check("K2",t2)])),
    parse("we",sheet("East","WE",13,[c1])),
    parse("wn",sheet("North","WN",14,[c2])),
    parse("ar",sheet("Check","AR",15,[attest("S1",c1),attest("S2",c2)])),
  ],query);
  assert.equal(pairLanes(after,"Post").length,0);
  assert.equal(after.overall.best,null);
});
