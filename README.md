# Paintopia — Artist Discovery & Exhibition Platform

Paintopia is a full-stack web application that helps independent and emerging painters showcase their paintings and discover verified physical art exhibitions nearby.

## Tech Stack
- **Frontend:** HTML, CSS, JavaScript, Leaflet + OpenStreetMap
- **Backend:** Node.js, Express.js, Express Sessions (`connect-pg-simple`), `bcrypt`, `multer`
- **Database:** Neon PostgreSQL (`pg`)
- **Image Storage:** Cloudinary

## Setup Instructions (Neon DB + Cloudinary)

1. **Install dependencies:**
   ```powershell
   npm install
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env` and add your Neon `DATABASE_URL` and Cloudinary credentials:
   ```powershell
   Copy-Item .env.example .env
   notepad .env
   ```

3. **Initialize Neon PostgreSQL tables:**
   ```powershell
   npm run init-db
   ```

4. **Create the initial Admin account:**
   ```powershell
   npm run init-admin
   ```

5. **Start the server:**
   ```powershell
   npm start
   ```
   Open `http://localhost:3000` in your browser.
