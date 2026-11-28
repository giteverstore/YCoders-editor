import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { analyzeCatalog } from './q250-practice-analysis.mjs'
const option=name=>{const index=process.argv.indexOf(name);return index>=0?process.argv[index+1]:undefined}
const learnerRoot=resolve(option('--learner-root')??'.tmp-learner-postauth'), outputPath=option('--output')
const questions=JSON.parse(await readFile(resolve(learnerRoot,'src/practice/data/q250PracticeQuestions.json'),'utf8'))
const contracts=await import(pathToFileURL(resolve(learnerRoot,'src/compiler/function-mode/functionExecutionContract.js')).href)
const rows=analyzeCatalog(questions,contracts.resolvePracticeExecutionContract).map(({contract:_contract,...row})=>row), supported=rows.filter(({status})=>status==='supported')
const report={generatedBy:'report-q250-practice-migration-v2',destructive:false,total:rows.length,supported:supported.length,deferred:rows.length-supported.length,byExecutionMode:Object.fromEntries(['function','stateful'].map(mode=>[mode,supported.filter(row=>row.proposedExecutionMode===mode).length])),rows}
const serialized=`${JSON.stringify(report,null,2)}\n`;if(outputPath)await writeFile(resolve(outputPath),serialized,{flag:'w'});else process.stdout.write(serialized)
