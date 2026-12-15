#!/usr/bin/env node
/**
 * npm run check:temporal-artifacts -- --backend both --out build/temporal-artifacts/report.json
 * For one repro add --scenario reverse --mode interpolate --ratio 2 --scale 0.67
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openHeadlessChrome, evaluate, waitForExpression } from "./headless-chrome.mjs";

const { values } = parseArgs({ options: {
  url: { type:"string", default:"https://localhost:7478/fly/" },
  backend: { type:"string", default:"webgpu" },
  out: { type:"string", default:"build/temporal-artifacts/report.json" },
  scenario: { type:"string" }, mode: { type:"string" }, ratio: { type:"string" }, scale: { type:"string" },
} });
const output=resolve(values.out);
const dir=dirname(output);
await mkdir(dir,{recursive:true});
const reports=[];
const write=()=>writeFile(output,JSON.stringify({at:new Date().toISOString(),reports},null,2)+"\n");
const options = (name, valid) => {
  if (!values[name] || values[name]==="both" && name==="backend") return valid;
  const list=valid.filter(v=>values[name].split(",").includes(String(v)));
  if (!list.length) throw Error("Invalid "+name);
  return list;
};

async function run(backend) {
  const profile=await mkdtemp(join(dir,"profile-"));
  let chrome;
  const errors=[], results=[];
  const report={backend,ok:false,errors,results};
  reports.push(report);
  try {
    chrome=await openHeadlessChrome(profile,process.env.CHROME_BIN,["--ignore-certificate-errors","--enable-webgpu-developer-features"]);
    const {targetId}=await chrome.send("Target.createTarget",{url:"about:blank"});
    const {sessionId}=await chrome.send("Target.attachToTarget",{targetId,flatten:true});
    const send=(method,params)=>chrome.send(method,params,sessionId);
    const read=expression=>evaluate(chrome,sessionId,expression);
    chrome.onEvent(m=>{
      if(m.sessionId!==sessionId) return;
      const p=m.params;
      if (m.method==="Runtime.exceptionThrown") errors.push(p.exceptionDetails.exception?.description??p.exceptionDetails.text);
      if (m.method==="Runtime.consoleAPICalled" || m.method==="Log.entryAdded") {
        const message=p.entry?.text??p.args.map(a=>a.value??a.description).join(" ");
        if ((p.entry?.level??p.type)==="error" || /validation error|gl_invalid|shader error|uncapturederror/i.test(message)) {
          if(errors.length<12) errors.push((p.entry?.url??"")+" "+message.slice(0,600));
        }
      }
    });
    for(const domain of ["Page","Runtime","Log"]) await send(domain+".enable");
    // Use the app origin and the dev server's module graph, without starting a
    // second, asynchronously driven simulator behind the deterministic scene.
    await send("Page.navigate",{url:new URL("/scripts/temporal-flight.html",values.url).href});
    await waitForExpression(chrome,sessionId,"document.readyState==='complete' && location.pathname.endsWith('/scripts/temporal-flight.html')");
    const names=await read(`(async()=>{
      const m=await import("/scripts/temporal-flight-scene.mjs");
      window.probe=await m.createFlightCheck("${backend}");
      return Object.keys(m.scenarios)
    })()`);
    report.info=await read("probe.info");
    console.log(report.info);
    for(const name of options("scenario",names)) {
      const spec=JSON.stringify(name);
      await read("probe.reference("+spec+")");
      for(const scale of options("scale",[.67,1])) for(const mode of options("mode",["off","extrapolate","interpolate"])) {
        for(const ratio of mode==="off"?[1]:options("ratio",[2,3,4])) {
          const config={name,mode,scale,ratio};
          const label=[backend,name,mode,scale,ratio].join("-");
          let row;
          try {
            const {png,problems,...data}=await read("probe.run("+JSON.stringify({...config,evidence:true})+")");
            if(problems.length) errors.push(...problems);
            if(png) await writeFile(join(dir,label+".png"),Buffer.from(png,"base64"));
            row={...config,...data};
          } catch(e) {row={...config,failures:[e.message.slice(0,650)]};}
          results.push(row);
          console.log(row.failures.length?"FAIL":"PASS",label,row.failures.slice(0,3).join(", ")||"");
          await write();
        }
      }
    }
    report.ok=results.length>0&&!errors.length&&results.every(row=>!row.failures.length);
  } catch (error) {
    errors.push(error.message);
  } finally {
    await chrome?.close();
    await rm(profile,{recursive:true,force:true});
    if(errors.length) console.error(errors.slice(0,6));
    await write();
  }
}
for(const backend of options("backend",["webgpu","webgl2"])) await run(backend);
if(!reports.every(r=>r.ok)) process.exitCode=1;
