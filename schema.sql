-- Attendify PostgreSQL (Neon) Database Schema
-- Uses core tables: users, classes, login, attendance

-- 1. USERS TABLE (students, faculty, admins)
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    email VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'faculty', 'admin')),
    register_number VARCHAR(50) NULL UNIQUE,
    department VARCHAR(80) NULL,
    class_name VARCHAR(50) NULL,
    section VARCHAR(20) NULL,
    assigned_sections JSONB NULL,
    profile_image TEXT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_users_role_class_section
    ON users (role, class_name, section);

-- 2. CLASSES & SECTIONS TABLE (managed by Admin, assigned to Faculty)
CREATE TABLE IF NOT EXISTS classes (
    id SERIAL PRIMARY KEY,
    class_name VARCHAR(50) NOT NULL,
    section VARCHAR(20) NOT NULL,
    subject VARCHAR(100) NOT NULL DEFAULT 'General',
    faculty_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_class_section_subject UNIQUE (class_name, section, subject)
);

CREATE INDEX IF NOT EXISTS idx_classes_faculty
    ON classes (faculty_id);

-- 3. LOGIN TABLE (stores login history)
CREATE TABLE IF NOT EXISTS login (
    id SERIAL PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email VARCHAR(150) NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('student', 'faculty', 'admin')),
    login_time TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    ip_address VARCHAR(45) NULL,
    user_agent VARCHAR(255) NULL
);

CREATE INDEX IF NOT EXISTS idx_login_user_time
    ON login (user_id, login_time);

-- 4. ATTENDANCE TABLE (subject-aware daily attendance)
CREATE TABLE IF NOT EXISTS attendance (
    id SERIAL PRIMARY KEY,
    student_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    faculty_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
    class_name VARCHAR(50) NOT NULL,
    section VARCHAR(20) NOT NULL,
    subject VARCHAR(100) NOT NULL DEFAULT 'General',
    attendance_date DATE NOT NULL,
    status VARCHAR(20) NOT NULL CHECK (status IN ('Present', 'Absent')),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_student_attendance_date_subject UNIQUE (student_id, attendance_date, subject)
);

CREATE INDEX IF NOT EXISTS idx_attendance_date_class_section
    ON attendance (attendance_date, class_name, section);

CREATE INDEX IF NOT EXISTS idx_attendance_faculty
    ON attendance (faculty_id);

CREATE INDEX IF NOT EXISTS idx_attendance_student_date
    ON attendance (student_id, attendance_date);
