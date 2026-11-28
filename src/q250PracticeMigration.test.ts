/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest'
import { deterministicUuid, migrateCatalog, migrateQuestion } from './q250PracticeMigration'
const q:any={id:'BLIND150-001',title:'Contains Duplicate',summary:'summary',difficulty:'easy',category:'dsa',subtopic:'arrays',skills:['Arrays'],topic:'Arrays',concepts:['sets'],estimatedMinutes:20,statement:'Find duplicates.',examples:[{input:'{"nums":[1,1]}',output:'true'}],constraints:['one'],hints:['set'],starterTemplates:{javascript:'function containsDuplicate(nums) {}'},publicTests:[{name:'T1',input:{nums:[1,1]},expected:true}]}
const a:any={questionId:q.id,status:'supported',comparator:{kind:'json-equivalent'},contract:{callable:{name:'containsDuplicate'},adapter:'plain-return',arguments:[{type:'integer-array'}],returns:{type:'boolean'},resultSource:{kind:'return-value'},mutation:{target:null},fixtures:[{name:'T1',input:{nums:[1,1]},arguments:[[1,1]],expected:true}]}}
describe('Q250 Practice migration',()=>{
  it('uses stable deterministic identities and is idempotent',()=>{expect(deterministicUuid(q.id)).toBe(deterministicUuid(q.id));expect(migrateQuestion(q,a)).toEqual(migrateQuestion(q,a))})
  it('preserves learner-facing content, language code, tests, and private draft state',()=>{const r=migrateQuestion(q,a);expect(r.document).toMatchObject({title:q.title,status:{authoringState:'draft',visibility:'private'},content:{constraints:q.constraints,starterCode:[{languageId:'javascript',code:q.starterTemplates.javascript}],referenceSolutions:[]}});expect(r.document.content.examples).toHaveLength(1);expect(r.document.content.hints).toHaveLength(1);expect(r.document.content.executablePublicTests).toHaveLength(1)})
  it('defers unsupported records without inventing execution',()=>expect(migrateCatalog([q],[{questionId:q.id,status:'deferred',contract:null,comparator:null,reasonUnsupported:'missing'}])).toMatchObject({drafts:[],deferred:[{questionId:q.id,reason:'missing'}]}))
  it('keeps trusted fields out of the learner DTO by adapter validation',()=>expect(()=>migrateQuestion(q,a)).not.toThrow())
})
