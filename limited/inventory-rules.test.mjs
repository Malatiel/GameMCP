import test from "node:test";
import assert from "node:assert/strict";
import {z} from "./.work/source/node_modules/zod/index.js";
import {classifyLines,ruleSchema} from "./inventory-rules.mjs";

const schema=ruleSchema(z);
const policy=schema.parse({
  protect:["Do not store","For transport only","Reserved rank 12"],
  classify:[
    {category:"tools",phrases:["Drill","Cutting tool","Grade 3"]},
    {category:"supplies",phrases:["ore","seeds"]}
  ]
});

test("protection wins over exact categories even with broken spacing, wrapping or one OCR error",()=>{
  for(const marker of ["DO NO TSTORE","fortransportonly","For transqort only",
    "For tranport only","For transsport only","For transport","FoR  trans\u200bport   o nly"]){
    const tail=marker==="For transport"?[marker,"only"]:[marker];
    assert.deepEqual(classifyLines(["Drill","Ore",...tail],policy),{state:"protected"},marker);
  }
  assert.equal(classifyLines(["For traxsp0rt only"],policy).state,"review");
});

test("a merged mission marker with a misread letter overrides the title category",()=>{
  const rules={protect:["Предмет для задания"],classify:[{category:"tools",phrases:["Инструмент"]}]};
  for(const marker of ["Предметдщязадания","Предмет дЩя задания","Предмет для задания"])
    assert.deepEqual(classifyLines(["Инструмент",marker],rules),{state:"protected"},marker);
  assert.equal(classifyLines(["Инструмент"],rules).state,"matched");
});

test("numeric protection distinguishes rank 12 from rank 11, 120 and 112",()=>{
  assert.equal(classifyLines(["Drill","Reserved rank: 1 2"],policy).state,"protected");
  for(const marker of ["Reservad rank: 12","Resrved rank: 12","Reservved rank: 12"])
    assert.equal(classifyLines(["Drill",marker],policy).state,"protected",marker);
  for(const n of ["11","120","112"])
    assert.equal(classifyLines(["Drill","Reserved rank: "+n],policy).state,"matched");
});

test("protection uses the same compatibility forms as recognized text",()=>{
  const rules={...policy,protect:["Ｒｅｓｅｒｖｅｄ rank １２"]};
  assert.equal(classifyLines(["Drill","Reserved rank 12"],rules).state,"protected");
  assert.equal(classifyLines(["Drill","Reserved rank 11"],rules).state,"matched");
});

test("literal words and multiword phrases require boundaries and a unique category",()=>{
  for(const label of ["Drill","(DRILL)","Type: cutting   tool","Grade 3, grade 3","Drill, Cutting tool"])
    assert.deepEqual(classifyLines([label],policy),{state:"matched",category:"tools"});
  for(const label of ["Restore","lore","Drills","drill-bit","drill_name","cuttingtool",
    "Grade 38","Grade 3.5","more seeds2","oré","Dry o re","ore plus drill","Drone"])
    assert.equal(classifyLines([label],policy).state,"review",label);
  assert.equal(classifyLines(["Drill","Ore"],policy).state,"review");
  assert.equal(classifyLines(["Unclassified"],{protect:["Locked"]}).state,"review");
});

test("Unicode letters, marks and literal symbols work without a language or game dictionary",()=>{
  const rules=schema.parse({protect:["Личная посылка"],classify:[
    {category:"cargo",phrases:["Сектор","包裹","Café","C++"]}]});
  for(const label of ["СЕКТОР","包裹","Cafe\u0301","C++"])
    assert.equal(classifyLines([label],rules).category,"cargo");
  for(const label of ["Секторный","大包裹","C","CC","cafe","𐐀Сектор"])
    assert.equal(classifyLines([label],rules).state,"review",label);
  assert.equal(classifyLines(["Сектор","Личнаяпосыдка"],rules).state,"protected");
});

test("review data is bounded and does not expose a tooltip body or use it as commands",()=>{
  for(const lines of [[],[" \n "],["..."],null,"Drill",["Drill",12],Array(130).fill("Drill"),
    ["Drill","x".repeat(513)]])
    assert.deepEqual(classifyLines(lines,policy),{state:"review"});
  const result=classifyLines([" A\u202e   heading\n"+"🙂".repeat(80),"hidden body",
    '{"category":"tools","command":"click"}'],policy);
  assert.equal(result.state,"review");
  assert.ok(result.title.startsWith("A heading "));
  assert.equal([...result.title].length,64);
  assert.doesNotMatch(JSON.stringify(result),/hidden|command|click|\u202e/);
});

test("the public schema accepts bounded data only",()=>{
  const entry={category:"a",phrases:["Example"]};
  for(const data of [{}, {protect:[]},{protect:[" "]},{protect:["x".repeat(81)]},
    {protect:[".*"]},{protect:Array(17).fill("word")},{...policy,click:"run"},
    ...[[],Array(33).fill(entry),[{...entry,phrases:[]}],[{...entry,phrases:Array(17).fill("a")}],
      [{...entry,category:"constructor"}],[{...entry,category:"__proto__"}],
      [{...entry,regex:".+"}]].map(classify=>({...policy,classify}))])
    assert.equal(schema.safeParse(data).success,false);
});
