# Stage 1: Build the Vite app
FROM node:22.23.4-alpine@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914 AS builder
RUN test "$(node --version)" = "v22.23.4"
ARG SOURCE_COMMIT=development
ENV SOURCE_COMMIT=${SOURCE_COMMIT}
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
# Only the Terra workflow opts into building this descriptor. The regular
# image retains its original manifest and has no staging descriptor.
ARG TERRA_MANIFEST=false
RUN if [ "$TERRA_MANIFEST" = true ]; then node scripts/terra-manifest.mjs; fi
RUN node -e "require('fs').writeFileSync('/app/build/release.json',JSON.stringify({sourceCommit:process.env.SOURCE_COMMIT,version:require('./package.json').version}))"

# Stage 2: Serve with Nginx
FROM docker.io/library/nginx:1.31.9-alpine-slim@sha256:5bfced78d24d644270bedb0a9968697042e38d5c03fb6354603df025279c1cbe
RUN apk add --no-cache libcrypto3=3.5.10-r0 libssl3=3.5.10-r0
ARG SOURCE_COMMIT=development
LABEL org.opencontainers.image.revision=${SOURCE_COMMIT}
EXPOSE 80
COPY --from=builder /app/build /usr/share/nginx/html
COPY ./nginx.conf /etc/nginx/nginx.conf
