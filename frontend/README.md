# SocialCert
Babbage Certified Identity

## Development Instructions

Clone the repo, then run `npm i` to install packages.

To start the live development server on `localhost:3000`, run `npm run start`.

Your browser should automatically open, and your changes should be reflected on-screen whenever you reload.

At `staging.socialcert.net`, use a Terra Testnet wallet and an enabled QA inbox. The staging frontend checks the wallet against a Terra block before sending or verifying a code. It only offers private Email certificates, and it confirms the issuer signature and saved certificate before reporting success. Send code and Verify code share the same authenticated connection during this page visit. Wallet requests can still appear for signing or checking the issuer, and saving the certificate remains a separate wallet authorization. Verification requires mutual authentication with the configured issuer. The transport refuses redirects.

## License

The license for the code in this repository is the Open BSV License.

### Continuing a Terra certificate request

After entering the code, return to **Verify Email** and choose **Check certificate status** if the app closes or the response is lost. The site remembers only an opaque request ID. Check with the Terra wallet that started the request. If the issuer has the original certificate and the wallet does not, choose **Save original certificate** to continue. Issuance stays private on Terra.
