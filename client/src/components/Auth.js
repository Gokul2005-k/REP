import React, { useState } from "react";
import axios from "axios";
import "./Auth.css";

const API = "http://localhost:5000";

export default function Auth({ setUser }) {
  const [mode, setMode] = useState("login"); // 'login' | 'signup'
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const switchMode = () => {
    setMode((prev) => (prev === "login" ? "signup" : "login"));
    setError("");
    setUsername("");
    setEmail("");
    setPassword("");
  };

  const handleSignup = async () => {
    try {
      setLoading(true);
      setError("");
      if (!username || !email || !password)
        return setError("Please fill all fields");
      await axios.post(
        `${API}/api/auth/signup`,
        { username, email, password },
        { withCredentials: true }
      );
      alert("Account created successfully. Please login.");
      setMode("login");
    } catch (e) {
      setError(e.response?.data?.message || "Signup failed. Try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async () => {
    try {
      setLoading(true);
      setError("");
      if (!email || !password) return setError("Enter email and password");
      const res = await axios.post(
        `${API}/api/auth/login`,
        { email, password },
        { withCredentials: true }
      );
      const u = res.data?.user;
      if (!u) return setError("Login failed. Try again.");
      const userPayload = { id: u.id, username: u.username, email: u.email };
      localStorage.setItem("user", JSON.stringify(userPayload));
      setUser(userPayload);
    } catch (e) {
      setError(e.response?.data?.message || "Login failed. Try again.");
    } finally {
      setLoading(false);
    }
  };

  const onSubmit = (e) => {
    e.preventDefault();
    if (mode === "login") handleLogin();
    else handleSignup();
  };

  return (
    <div className="auth-container">
      <div className="auth-box">
        <h2>{mode === "login" ? "Login" : "Create your account"}</h2>

        {error && <div className="error">{error}</div>}

        <form onSubmit={onSubmit}>
          {mode === "signup" && (
            <input
              type="text"
              placeholder="Username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
          )}

          <input
            type="email"
            placeholder="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />

          {/* Simple password input: toggle removed */}
          <input
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />

          <button type="submit" disabled={loading}>
            {loading
              ? mode === "login"
                ? "Logging in..."
                : "Creating..."
              : mode === "login"
              ? "Login"
              : "Sign Up"}
          </button>
        </form>

        <p>
          {mode === "login"
            ? "Don't have an account?"
            : "Already have an account?"}{" "}
          <a
            href="#switch"
            onClick={(e) => {
              e.preventDefault();
              switchMode();
            }}
          >
            {mode === "login" ? "Sign up" : "Login"}
          </a>
        </p>
      </div>
    </div>
  );
}
