"use client";

import { useEffect, useRef, useState } from "react";

// Browser speech in/out (Web Speech API). Works in Chrome/Edge, hidden elsewhere.
export function useVoice(onFinal: (text: string) => void) {
  const cb = useRef(onFinal);
  cb.current = onFinal;
  const rec = useRef<any>(null);
  const [supported, setSupported] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakOn, setSpeakOn] = useState(false);

  useEffect(() => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    setCanSpeak("speechSynthesis" in window);
    if (!SR) return;
    const r = new SR();
    r.lang = "en-IN";
    r.interimResults = false;
    r.onresult = (e: any) => {
      const t = e.results[0][0].transcript;
      if (t) cb.current(t);
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setSupported(true);
  }, []);

  function toggleListen() {
    if (!rec.current) return;
    if (listening) {
      rec.current.stop();
    } else {
      window.speechSynthesis?.cancel();
      rec.current.start();
      setListening(true);
    }
  }

  function speak(text: string) {
    if (!speakOn || !("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text.replace(/\*\*/g, "").replace(/₹/g, "rupees "));
    u.lang = "en-IN";
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }

  return { supported, canSpeak, listening, speakOn, setSpeakOn, toggleListen, speak };
}
