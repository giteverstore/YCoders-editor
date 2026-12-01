import { z } from 'zod'

import { uuidSchema } from '../../core/identifiers.js'
import { codeByLanguageSchema, difficultySchema, domainBlocksSchema, hintSchema, languageConfigurationSchema } from '../shared.js'

const validatorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file-exists'), path: z.string().min(1).max(500).refine((path) => !path.includes('..'), 'Parent path segments are not allowed') }).strict(),
  z.object({ kind: z.literal('file-contains'), path: z.string().min(1).max(500).refine((path) => !path.includes('..')), pattern: z.string().min(1).max(1000), match: z.enum(['literal', 'regex']) }).strict(),
  z.object({ kind: z.literal('output-equals'), commandId: z.string().regex(/^[a-z][a-z0-9-]*$/), expected: z.string().max(50_000), normalizeWhitespace: z.boolean() }).strict(),
  z.object({ kind: z.literal('tests-pass'), suiteId: z.string().regex(/^[a-z][a-z0-9-]*$/) }).strict(),
])

const projectTaskSchema = z.object({ id: uuidSchema, title: z.string().min(1).max(200), instructions: domainBlocksSchema('project'), hints: z.array(hintSchema).max(20), validators: z.array(validatorSchema).min(1).max(50) }).strict()
const checkpointSchema = z.object({ id: uuidSchema, title: z.string().min(1).max(200), description: domainBlocksSchema('project'), tasks: z.array(projectTaskSchema).min(1).max(100) }).strict()
const javaMainClassSchema = z.string().regex(/^(?:[A-Za-z_$][A-Za-z0-9_$]*)(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/)
const projectCapabilitiesSchema = z.object({ multiFile: z.boolean().optional(), filesystem: z.boolean().optional(), generatedFiles: z.boolean().optional(), network: z.boolean().optional(), packages: z.boolean().optional(), database: z.boolean().optional(), interactiveInput: z.boolean().optional() }).strict()
const projectLearnerContractSchema = z.object({
  runtimes: z.array(z.object({ languageId: z.string().regex(/^[a-z][a-z0-9-]*$/), runtimeId: z.string().regex(/^[a-z][a-z0-9-]*$/), entrypoint: z.string().min(1).max(500).refine((path) => !path.includes('..')), mainClass: javaMainClassSchema.optional(), capabilityRequirements: projectCapabilitiesSchema.optional() }).strict()).min(1).max(20),
  validatorIds: z.record(z.string().min(1).max(300), z.string().regex(/^[a-z][a-z0-9-]*$/)),
}).strict()

export const projectContentSchema = z.object({
  difficulty: difficultySchema,
  learningObjectives: z.array(z.string().min(1).max(500)).min(1).max(50),
  languages: languageConfigurationSchema,
  projectMetadata: z.object({ topics: z.array(z.string().max(80)).max(30), estimatedMinutes: z.number().int().positive().max(100_000) }).strict(),
  starterWorkspace: z.object({ files: z.array(z.object({ path: z.string().min(1).max(500).refine((path) => !path.includes('..')), languageId: z.string().min(1), content: z.string().max(350_000), encoding: z.enum(['utf-8', 'base64']).optional(), mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml', 'image/webp', 'font/woff', 'font/woff2', 'application/json']).optional() }).strict()).max(200), code: codeByLanguageSchema }).strict(),
  instructions: domainBlocksSchema('project'),
  checkpoints: z.array(checkpointSchema).min(1).max(100),
  completionCriteria: z.array(z.string().min(1).max(500)).min(1).max(50),
  validation: z.object({ validators: z.array(validatorSchema).min(1).max(100), requireAll: z.boolean() }).strict(),
  learnerContract: projectLearnerContractSchema.optional(),
}).strict().superRefine((value, context) => {
  const entities: Array<{ id: string }> = []
  value.checkpoints.forEach((checkpoint) => entities.push(checkpoint, ...checkpoint.tasks))
  const ids = entities.map((item) => item.id)
  if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', path: ['checkpoints'], message: 'Checkpoint and task IDs must be unique' })
  const supported = new Set(value.languages.supported.map((language) => language.id))
  value.starterWorkspace.files.forEach((file, index) => { if (!supported.has(file.languageId)) context.addIssue({ code: 'custom', path: ['starterWorkspace', 'files', index, 'languageId'], message: 'Language is not configured' }) })
  value.starterWorkspace.files.forEach((file, index) => {
    if (file.encoding !== 'base64') return
    const encoded = file.content.replace(/\s/g, '')
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) context.addIssue({ code: 'custom', path: ['starterWorkspace', 'files', index, 'content'], message: 'Binary Project assets require valid base64 content' })
    if (!file.mimeType) context.addIssue({ code: 'custom', path: ['starterWorkspace', 'files', index, 'mimeType'], message: 'Binary Project assets require an allowed MIME type' })
    const bytes = Math.max(0, (encoded.length * 3) / 4 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0))
    if (bytes > 256 * 1024) context.addIssue({ code: 'custom', path: ['starterWorkspace', 'files', index, 'content'], message: 'Binary Project assets must not exceed 256 KiB' })
  })
  if (value.learnerContract) {
    const runtimeLanguages = value.learnerContract.runtimes.map(({ languageId }) => languageId)
    if (new Set(runtimeLanguages).size !== runtimeLanguages.length || runtimeLanguages.length !== supported.size || runtimeLanguages.some((languageId) => !supported.has(languageId))) context.addIssue({ code: 'custom', path: ['learnerContract', 'runtimes'], message: 'Every supported language requires exactly one learner runtime contract' })
    value.learnerContract.runtimes.forEach((runtime, index) => {
      if (!value.starterWorkspace.files.some((file) => file.path === runtime.entrypoint && file.languageId === runtime.languageId)) context.addIssue({ code: 'custom', path: ['learnerContract', 'runtimes', index, 'entrypoint'], message: 'Runtime entrypoint must reference a starter workspace file for its language' })
      if (runtime.languageId === 'java' && !runtime.mainClass) context.addIssue({ code: 'custom', path: ['learnerContract', 'runtimes', index, 'mainClass'], message: 'Java Project runtimes require an explicit mainClass' })
    })
  }
})

export type ProjectContent = z.infer<typeof projectContentSchema>
export type ProjectValidator = z.infer<typeof validatorSchema>
