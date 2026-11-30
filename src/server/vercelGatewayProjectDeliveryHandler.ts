import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getProjectDeliveryServerDependencies } from './firebaseAdmin.server.js'
import { handleGatewayProjectDeliveryApi } from './gatewayProjectDeliveryApi.js'
import type { GatewayDeliveryRequest } from './gatewayCourseDeliveryApi.js'
import { createGatewayServiceVerifier } from './gatewayServiceAuth.js'

export async function runGatewayProjectDeliveryHandler(request: VercelRequest, response: VercelResponse, kind: GatewayDeliveryRequest['kind']) {
  const authorization = Array.isArray(request.headers.authorization) ? request.headers.authorization[0] : request.headers.authorization
  const correlationId = Array.isArray(request.headers['x-correlation-id']) ? request.headers['x-correlation-id'][0] : request.headers['x-correlation-id']
  const value = (name: string) => Array.isArray(request.query[name]) ? request.query[name]![0] : request.query[name]
  const baseVerifier = createGatewayServiceVerifier()
  const result = await handleGatewayProjectDeliveryApi({ authorization, correlationId, method: request.method ?? 'GET', path: request.url?.split('?')[0] ?? '/', contentId: value('contentId'), version: value('version'), assetId: value('assetId'), kind }, { ...getProjectDeliveryServerDependencies(), verifier: baseVerifier })
  Object.entries(result.headers).forEach(([name, header]) => response.setHeader(name, header))
  if (result.bytes) response.status(result.status).send(Buffer.from(result.bytes)); else response.status(result.status).json(result.body)
}
