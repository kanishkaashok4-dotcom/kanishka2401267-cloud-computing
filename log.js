
async function login(event) {
    event.preventDefault();

    let email = document.getElementById("email").value;
    let password = document.getElementById("password").value;

    console.log("Login button clicked");
    console.log("Email:", email);

    try {
        console.log("Sending request to server...");

        const response = await fetch("http://localhost:3000/login", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                email: email,
                password: password
            })
        });

        console.log("Server response status:", response.status);

        const text = await response.text();

        console.log("Server response:", text);

        let result;

        try {
            result = JSON.parse(text);
        } catch (error) {
            throw new Error("Server did not return valid JSON: " + text);
        }

        if (response.ok && result.success) {
            alert(result.message);
            window.location.href = "resume.html";
        } else {
            alert(result.message || "Login failed!");
        }

    } catch (error) {
        console.error("LOGIN ERROR:", error);
        alert("Error: " + error.message);
    }
}
