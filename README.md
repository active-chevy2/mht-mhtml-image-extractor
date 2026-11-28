# MHT & MHTML Image Extractor

<a href="https://www.aihonestybadge.com" target="_blank" rel="noopener"><img src="https://www.aihonestybadge.com/badges/ai-generated-small.svg" alt="AI Generated" height="20"></a>

> This content has been generated with the assistance of AI. We kindly ask that anyone who feels uncomfortable with AI or its users to please refrain from engaging. Thank you for your understanding.

A lightweight, 100% client-side web application for extracting, previewing, renaming, and downloading images as a `.zip` archive from `.mht` and `.mhtml` web archive files, served by Nginx in Docker with zero external CDN dependencies.

## Features

- **Binary-Safe MIME Multipart Parser:** Reads files locally via `ArrayBuffer`, traverses nested `multipart/*` sections, decodes `base64`, `quoted-printable`, and `7bit`/`8bit`/`binary` payloads, detects formats via magic bytes (`PNG`, `JPG`, `WEBP`, `GIF`, `SVG`, `ICO`, `BMP`, `AVIF`), and extracts inline HTML/CSS `data:image/*` URIs.
- **Interactive Preview & Filtering:** Filter by image format, toggle inline `data:` URIs, skip tracking pixels (`< 1 KB`), rename files inline, inspect full-resolution images in a lightbox modal, or save individual images.
- **Zero-Dependency ZIP Builder:** Packages selected images into a valid PKZIP archive with IEEE 802.3 CRC-32 checksums and automatic duplicate filename resolution directly in your browser.
- **Strict CSP Compatible:** All HTML, CSS, and JavaScript are self-hosted in `public/` with no inline scripts or third-party requests.

## Structure

- `public/` contains the static web application (`index.html`, `styles.css`, `app.js`, `favicon.svg`).
- `Dockerfile` builds the Nginx Alpine image with health checks and safe file permissions.
- `docker-compose.yml` runs the container with read-only root filesystem hardening and log rotation.
- `nginx.conf` configures gzip compression, strict HTTP security headers (`Content-Security-Policy` allowing `blob:` image previews), asset caching, `/health` checks, and SPA fallback routing.
- `.env.example` provides optional environment variables such as `HOST_PORT`.

## Run locally

```bash
docker compose up -d --build
```

Open `http://localhost:8080` in your browser, or verify the health endpoint at `http://localhost:8080/health`.

## Customise port

Copy `.env.example` to `.env` and change `HOST_PORT` if port `8080` is already in use:

```bash
cp .env.example .env
```

## Stop locally

```bash
docker compose down
```

## Customise content

Edit the files inside `public/`, then rebuild the image:

```bash
docker compose up -d --build
```
