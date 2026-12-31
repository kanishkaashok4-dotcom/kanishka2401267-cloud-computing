
// ADD NEW PROJECT

function addProject() {
    let container = document.getElementById("project-inputs");
    let newProject = document.createElement("div");

    newProject.className = "dynamic-entry";

    newProject.innerHTML = `
        <label>Project Title</label>
        <input type="text" class="project-title"
        placeholder="Enter project title">

        <label>Project Description</label>
        <textarea class="project-description"
        placeholder="Describe your project"></textarea>

        <button type="button" class="remove-btn"
        onclick="this.parentElement.remove()">
            Remove Project
        </button>
    `;

    container.appendChild(newProject);
}


// ADD NEW CERTIFICATE

function addCertificate() {
    let container = document.getElementById("certificate-inputs");
    let newCertificate = document.createElement("div");

    newCertificate.className = "dynamic-entry";

    newCertificate.innerHTML = `
        <label>Certificate Name</label>
        <input type="text" class="certificate-name"
        placeholder="Enter certificate name">

        <label>Platform / Organization</label>
        <input type="text" class="certificate-platform"
        placeholder="Enter platform name">

        <label>Year</label>
        <input type="text" class="certificate-year"
        placeholder="Enter year">

        <button type="button" class="remove-btn"
        onclick="this.parentElement.remove()">
            Remove Certificate
        </button>
    `;

    container.appendChild(newCertificate);
}


// HELPER FUNCTION

function addPreviewText(container, tag, text, className = "") {
    if (!text.trim()) {
        return;
    }

    let element = document.createElement(tag);
    element.textContent = text;

    if (className) {
        element.className = className;
    }

    container.appendChild(element);
}


// GENERATE AND SAVE RESUME

async function generateResume() {

    // PERSONAL INFORMATION

    let name = document.getElementById("name").value;
    let email = document.getElementById("email").value;
    let phone = document.getElementById("phone").value;
    let address = document.getElementById("address").value;

    document.getElementById("rname").textContent =
        name || "YOUR NAME";

    document.getElementById("remail").textContent = email || "";
    document.getElementById("rphone").textContent = phone || "";
    document.getElementById("raddress").textContent = address || "";


    // CAREER OBJECTIVE

    let objective = document.getElementById("objective").value;

    document.getElementById("robjective").textContent =
        objective || "Your professional summary will appear here.";


    // EDUCATION

    let degree = document.getElementById("degree").value;
    let college = document.getElementById("college").value;
    let year = document.getElementById("year").value;
    let cgpa = document.getElementById("cgpa").value;

    let education = document.getElementById("reducation");

    education.innerHTML = "";

    addPreviewText(education, "h4", degree);
    addPreviewText(education, "p", college, "entry-meta");

    let educationDetails = [year, cgpa]
        .filter(value => value.trim())
        .join(" | ");

    addPreviewText(education, "p", educationDetails, "entry-meta");

    if (!education.children.length) {
        addPreviewText(education, "p",
            "Your education details will appear here.");
    }


    // TECHNICAL SKILLS

    let skills = document.getElementById("skills").value;

    document.getElementById("rskills").textContent =
        skills || "Your technical skills will appear here.";


    // MULTIPLE PROJECTS

    let projectContainer = document.getElementById("rprojects");

    projectContainer.innerHTML = "";

    let projectData = [];

    document.querySelectorAll("#project-inputs .dynamic-entry")
        .forEach(function(item) {

            let title = item.querySelector(".project-title").value;
            let description = item.querySelector(".project-description").value;

            if (title.trim() || description.trim()) {

                projectData.push({
                    title: title,
                    description: description
                });

                addPreviewText(projectContainer, "h4", title);
                addPreviewText(projectContainer, "p", description);
            }
        });

    if (!projectContainer.children.length) {
        addPreviewText(projectContainer, "p", "No projects added.");
    }


    // MULTIPLE CERTIFICATES

    let certificateContainer =
        document.getElementById("rcertificates");

    certificateContainer.innerHTML = "";

    let certificateData = [];

    document.querySelectorAll("#certificate-inputs .dynamic-entry")
        .forEach(function(item) {

            let certificateName =
                item.querySelector(".certificate-name").value;

            let platform =
                item.querySelector(".certificate-platform").value;

            let certificateYear =
                item.querySelector(".certificate-year").value;

            if (certificateName.trim() ||
                platform.trim() ||
                certificateYear.trim()) {

                certificateData.push({
                    name: certificateName,
                    platform: platform,
                    year: certificateYear
                });

                addPreviewText(certificateContainer, "h4", certificateName);

                let details = [platform, certificateYear]
                    .filter(value => value.trim())
                    .join(" | ");

                addPreviewText(certificateContainer, "p", details, "entry-meta");
            }
        });

    if (!certificateContainer.children.length) {
        addPreviewText(certificateContainer, "p", "No certifications added.");
    }


    // SAVE DETAILS IN NEON POSTGRESQL

    try {

        const response = await fetch("/save-resume", {
            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify({
                name: name,
                email: email,
                phone: phone,
                address: address,
                objective: objective,
                degree: degree,
                college: college,
                year: year,
                cgpa: cgpa,
                skills: skills,
                projects: projectData,
                certificates: certificateData
            })
        });

        const result = await response.json();

        if (response.ok && result.success) {
            alert("Resume saved successfully!");
        } else {
            alert(result.message || "Unable to save resume!");
        }

    } catch (error) {
        console.log(error);
        alert("Unable to connect to the server!");
    }
}
// DOWNLOAD RESUME AS PDF

function downloadResume() {

    window.print();

}


// CLEAR FORM AND RESET PREVIEW

function clearForm() {

    document.getElementById("resumeForm").reset();

    document.getElementById("project-inputs").innerHTML = `
        <div class="dynamic-entry">
            <label>Project Title</label>
            <input type="text" class="project-title"
            placeholder="Enter project title">

            <label>Project Description</label>
            <textarea class="project-description"
            placeholder="Describe your project"></textarea>
        </div>
    `;

    document.getElementById("certificate-inputs").innerHTML = `
        <div class="dynamic-entry">
            <label>Certificate Name</label>
            <input type="text" class="certificate-name"
            placeholder="Enter certificate name">

            <label>Platform / Organization</label>
            <input type="text" class="certificate-platform"
            placeholder="Enter platform name">

            <label>Year</label>
            <input type="text" class="certificate-year"
            placeholder="Enter year">
        </div>
    `;

    document.getElementById("rname").textContent = "YOUR NAME";
    document.getElementById("remail").textContent = "Email Address";
    document.getElementById("rphone").textContent = "Phone Number";
    document.getElementById("raddress").textContent = "Location";

    document.getElementById("robjective").textContent =
        "Your professional summary will appear here.";

    document.getElementById("reducation").textContent =
        "Your education details will appear here.";

    document.getElementById("rskills").textContent =
        "Your technical skills will appear here.";

    document.getElementById("rprojects").textContent =
        "Your projects will appear here.";

    document.getElementById("rcertificates").textContent =
        "Your certifications will appear here.";
}
