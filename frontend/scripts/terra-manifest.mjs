import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const issuer = read('../src/utils/terraIssuer.json').publicKey

// The wallet interprets this as an offer. It decides which access, if any,
// the person grants. Never include spending, disclosure or certificate saving.
export function terraManifest() {
  const { short_name, name, icons, start_url, display, theme_color, background_color } = read('../public/manifest.json')
  const groupPermissions = {
    description: 'Connect your wallet to verify your email. Saving the certificate needs your approval.',
    protocolPermissions: [
      { protocolID: [1, 'identity key retrieval'], description: 'Recognize your wallet during verification.' },
      { protocolID: [2, 'server hmac'], counterparty: 'self', description: 'Check your wallet connection.' },
      { protocolID: [2, 'auth message signature'], counterparty: issuer, description: 'Verify messages with SocialCert.' }
    ],
    basketAccess: [],
    certificateAccess: []
  }
  return {
    short_name, name, icons, start_url, display, theme_color, background_color,
    metanet: {
      schemaVersion: 1,
      brcs: ['BRC-100', 'BRC-116'],
      serverIdentityKey: issuer,
      groupPermissions
    },
    babbage: { groupPermissions }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL('../build/terra-manifest.json', import.meta.url), JSON.stringify(terraManifest()) + '\n')
}
