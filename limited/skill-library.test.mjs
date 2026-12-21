import test from "node:test";
import assert from "node:assert/strict";
import {skillNames,suggestSkills} from "./skill-library.mjs";

const names=(request,history)=>suggestSkills(request,history).suggestions.map(row=>row.skill);
const sample={skill:"inspect_unit",games:2,attempts:5,successes:4};

test("cold lookup returns bounded, genre-specific observations and checks",()=>{
  assert.deepEqual(names({genre:"rts"}),["read_resources","detect_production_idle","inspect_unit"]);
  assert.deepEqual(names({genre:"arpg",limit:6}),
    ["read_resources","inspect_equipment","search_market","inspect_skill_tree"]);
  assert.deepEqual(names({genre:"arpg",skill:"inspect_unit"},[sample]),[]);
  assert.deepEqual(names({genre:"generic",limit:6}),skillNames);
  assert.equal(names().length,3);
  for(const skill of skillNames){
    const {suggestions}=suggestSkills({skill});
    assert.equal(suggestions.length,1);
    const [row]=suggestions;
    assert.deepEqual(Object.keys(row),["skill","observe","verify"]);
    assert.equal(row.skill,skill);
    assert.ok(row.observe.length>=2&&row.observe.every(text=>typeof text==="string"&&text.length));
    assert.match(row.verify,/\S/);
  }
});

test("history rewards repeat success, breaks ties across games and respects context",()=>{
  const history=[sample,{...sample,skill:"detect_production_idle",games:1,attempts:1,successes:1},
    {...sample,skill:"search_market",games:4,attempts:20,successes:20}];
  assert.deepEqual(names({limit:2},history),["search_market","inspect_unit"]);
  assert.deepEqual(names({genre:"rts",limit:1},history),["inspect_unit"]);
  assert.deepEqual(names({genre:"rts",limit:1},[sample,{...sample,skill:"read_resources",games:1}]),["inspect_unit"]);
  assert.deepEqual(names({genre:"rts"},[{...sample,skill:"read_resources",successes:0}]),
    ["detect_production_idle","inspect_unit","read_resources"]);
});

test("only aggregate counts cross game boundaries, caller edits cannot alter templates",()=>{
  const query={skill:"inspect_unit"};
  const history=[{...sample,observe:["private"],verify:"private",game:"private",proof:"private",x:42}];
  const [clean]=suggestSkills(query).suggestions;
  const [row]=suggestSkills(query,history).suggestions;
  assert.deepEqual(row,{...clean,stats:{games:2,attempts:5,successes:4}});
  row.observe[0]="changed";
  row.stats.games=99;
  assert.deepEqual(suggestSkills(query).suggestions,[clean]);
  assert.deepEqual(history[0].games,2);
  assert.throws(()=>skillNames.push("custom"),TypeError);
});

test("unknown names, malformed filters and ambiguous aggregate rows fail closed",()=>{
  for(const query of [{genre:"constructor"},{skill:"__proto__"},{skill:["inspect_unit"]},
    {limit:0},{limit:7},{limit:1.2},{limit:"1"}])assert.throws(()=>suggestSkills(query),/Invalid skill query/);
  for(const item of [{skill:"toString"},{games:0},{games:6},{successes:-1},{successes:6},
    {attempts:Infinity},{attempts:1.5},{successes:"4"}])
    assert.throws(()=>suggestSkills({},[{...sample,...item}]),/Invalid skill history/);
  for(const rows of [null,{},[null],[sample,sample],Array(7).fill(sample)])
    assert.throws(()=>suggestSkills({},rows),/Invalid skill history/);
});
