-- Attendify MySQL Database Schema
-- Uses the core tables: users, login, attendance

CREATE DATABASE IF NOT EXISTS attendify
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE attendify;

-- 1. USERS TABLE (stores user profiles & securely hashed passwords)
CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    email VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('student', 'faculty', 'admin') NOT NULL DEFAULT 'student',
    register_number VARCHAR(50) NULL UNIQUE,
    class_name VARCHAR(50) NULL,
    section VARCHAR(20) NULL,
    assigned_sections JSON NULL,
    profile_image LONGTEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_users_role_class_section (role, class_name, section)
) ENGINE=InnoDB;

-- 2. LOGIN TABLE (stores login history)
CREATE TABLE IF NOT EXISTS login (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    email VARCHAR(150) NOT NULL,
    role ENUM('student', 'faculty', 'admin') NOT NULL,
    login_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    ip_address VARCHAR(45) NULL,
    user_agent VARCHAR(255) NULL,
    CONSTRAINT fk_login_user
        FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE,
    INDEX idx_login_user_time (user_id, login_time)
) ENGINE=InnoDB;

-- 3. ATTENDANCE TABLE
CREATE TABLE IF NOT EXISTS attendance (
    id INT AUTO_INCREMENT PRIMARY KEY,
    student_id INT NOT NULL,
    faculty_id INT NULL,
    class_name VARCHAR(50) NOT NULL,
    section VARCHAR(20) NOT NULL,
    attendance_date DATE NOT NULL,
    status ENUM('Present', 'Absent') NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_attendance_student
        FOREIGN KEY (student_id) REFERENCES users(id)
        ON DELETE CASCADE,
    CONSTRAINT fk_attendance_faculty
        FOREIGN KEY (faculty_id) REFERENCES users(id)
        ON DELETE SET NULL,
    UNIQUE KEY uq_student_attendance_date (student_id, attendance_date),
    INDEX idx_attendance_date_class_section (attendance_date, class_name, section),
    INDEX idx_attendance_faculty (faculty_id)
) ENGINE=InnoDB;

SELECT
    u.id AS student_id,
    u.full_name,
    u.email,
    a.class_name,
    a.section,
    a.attendance_date,
    a.status
FROM attendance a
JOIN users u ON a.student_id = u.id
WHERE a.class_name = ?
AND a.section = ?
AND a.attendance_date = ?
ORDER BY u.full_name;
