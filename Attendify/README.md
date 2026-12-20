# Attendify – Faculty & Student Attendance Management System

Full-stack Attendify application built with HTML, CSS, JavaScript, Node.js (Express), and MySQL (`users`, `login`, `attendance`).

## Project Structure

- `schema.sql` — MySQL schema (`attendify` database with `users`, `login`, and `attendance` tables)
- `db/pool.js` — `mysql2/promise` connection pool
- `db/initDb.js` — Idempotent schema verification and safe missing-column migration (no hardcoded users or data overwriting)
- `middleware/auth.js` — JWT authentication, role enforcement, and faculty section authorization
- `routes/auth.js` — Database-backed signup, login (with `login` history logging), profile, and password management APIs
- `routes/faculty.js` — Faculty dashboard, mark attendance, manage/update attendance, reports (daily/weekly/monthly, `<75%`), student roster & history APIs
- `routes/student.js` — Student weekly attendance API
- `routes/admin.js` — Admin user roster and attendance APIs
- `public/index.html`, `public/style.css`, `public/script.js` — Frontend UI
- `server.js` — Express server entry point

## Setup Instructions

1. Configure MySQL credentials in `.env` (copy from `.env.example`):
   ```env
   PORT=3000
   DB_HOST=localhost
   DB_PORT=3306
   DB_USER=root
   DB_PASSWORD=your_mysql_password
   DB_NAME=attendify
   JWT_SECRET=change_this_secret
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Initialize / verify the database tables:
   ```bash
   npm run init-db
   ```
4. Start the server:
   ```bash
   npm start
   ```
5. Open `http://localhost:3000` in your browser and register an account via **Sign Up** before logging in.
