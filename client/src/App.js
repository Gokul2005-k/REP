import React, { useEffect, useState } from "react";
import Auth from "./components/Auth";
import Chat from "./components/Chat";

function App() {
  const [user, setUser] = useState(null);

  useEffect(() => {
    const saved = localStorage.getItem("user");
    if (saved) setUser(JSON.parse(saved));
  }, []);

  return user ? (
    <Chat user={user} setUser={setUser} />
  ) : (
    <Auth setUser={setUser} />
  );
}

export default App;
