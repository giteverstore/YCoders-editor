import { describe, expect, it, vi } from 'vitest'
import { handleGatewayProjectDeliveryApi } from './gatewayProjectDeliveryApi'

const projectId = '40000000-0000-4000-8000-000000000001'
const request = (overrides: Record<string, unknown> = {}) => ({ authorization: 'Bearer service-token', correlationId: 'correlation', method: 'GET', path: `/api/v2/gateway/projects/${projectId}`, kind: 'active' as const, contentId: projectId, ...overrides })

describe('gateway Project delivery API', () => {
  it('authenticates and serves an active immutable Project envelope', async () => {
    const verify = vi.fn(async () => ({ serviceId: 'learner-gateway', correlationId: 'verified-correlation' }))
    const active = vi.fn(async () => ({ namespace: 'v2', contentType: 'project', contentId: projectId, publicationVersion: 7 }))
    const result = await handleGatewayProjectDeliveryApi(request(), { verifier: { verify } as never, service: { active } as never })
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ authorization: 'Bearer service-token' }))
    expect(active).toHaveBeenCalledWith(projectId)
    expect(result).toMatchObject({ status: 200, headers: { 'X-Correlation-Id': 'verified-correlation' }, body: { ok: true, data: { contentType: 'project', publicationVersion: 7 } } })
  })

  it('rejects invalid identities before loading Project content', async () => {
    const active = vi.fn()
    const result = await handleGatewayProjectDeliveryApi(request({ contentId: 'not-a-uuid' }), { verifier: { verify: async () => ({ serviceId: 'learner-gateway', correlationId: 'correlation' }) } as never, service: { active } as never })
    expect(result).toMatchObject({ status: 422, body: { error: { code: 'V2_CONTENT_NOT_FOUND' } } })
    expect(active).not.toHaveBeenCalled()
  })
})
