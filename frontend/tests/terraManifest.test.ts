import { describe, expect, it } from 'vitest'
import { terraManifest } from '../scripts/terra-manifest.mjs'
import base from '../public/manifest.json'
import fixture from '../src/utils/terraIssuer.json'
import { families, requireTerraIssuer, type Metadata } from '../src/utils/certification'

const stage = 'https://staging.socialcert.net'
const metadata: Metadata = {
  issuer: { network: 'ttn', ...fixture },
  families: [{ ...families.email, fields: ['email'], enabled: true }],
  version: 'fixture',
  verification: { maxAgeSeconds: 300 }
}

describe('Terra wallet connection', () => {
  it('offers exactly three connection protocols to modern and legacy readers', () => {
    const manifest = terraManifest()
    const group = manifest.metanet.groupPermissions
    expect(manifest.metanet).toStrictEqual({
      schemaVersion: 1, brcs: ['BRC-100', 'BRC-116'], serverIdentityKey: fixture.publicKey,
      groupPermissions: {
        description: expect.stringContaining('Saving the certificate needs your approval'),
        protocolPermissions: [
          { protocolID: [1, 'identity key retrieval'], description: expect.any(String) },
          { protocolID: [2, 'server hmac'], counterparty: 'self', description: expect.any(String) },
          { protocolID: [2, 'auth message signature'], counterparty: fixture.publicKey, description: expect.any(String) }
        ],
        certificateAccess: [], basketAccess: []
      }
    })
    expect(manifest.babbage).toStrictEqual({ groupPermissions: group })
    expect(base.babbage).not.toHaveProperty('groupPermissions')
    expect(JSON.stringify(base)).not.toContain(fixture.publicKey)
  })
  it('binds the visit to the issuer, exact origin and Terra checkpoint', () => {
    expect(() => requireTerraIssuer(metadata, stage)).not.toThrow()
    for (const origin of ['https://socialcert.net', stage + '.example.org', 'http://staging.socialcert.net', stage + ':8080']) {
      expect(() => requireTerraIssuer(metadata, origin)).toThrow()
    }
    for (const change of [
      { network: 'test' as const }, { network: 'main' as const }, { publicKey: '03' + '0'.repeat(64) },
      { checkpoint: undefined }, { checkpoint: { ...fixture.checkpoint, hash: '0'.repeat(64) } },
      { checkpoint: { ...fixture.checkpoint, height: 35001 } }
    ]) {
      const invalid = { ...metadata, issuer: { ...metadata.issuer, ...change } }
      expect(() => requireTerraIssuer(invalid, stage)).toThrow()
    }
  })
})
