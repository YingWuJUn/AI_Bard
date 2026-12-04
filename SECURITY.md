# Security Policy

## Supported Versions

Security updates and defensive hardening are actively maintained for the latest beta release branch (`v0.2.x-beta`).

| Version | Supported          |
| ------- | ------------------ |
| 0.2.x   | :white_check_mark: |
| < 0.2.0 | :x:                |

## Threat Model & Defensive Scope

**AI Bard: Fantastic Journey** operates directly on desktop environments (Windows/macOS) and supports local area network (LAN) peer-to-peer memory synchronization alongside autonomous LLM/plugin execution. Our ongoing defensive security auditing focuses on:

1. **LAN Multi-Agent Sync Integrity:** Preventing unauthorized node spoofing, replay attacks, and malformed payload injection across LAN discovery and memory synchronization channels.
2. **Indirect Prompt Injection & Action Gating:** Ensuring untrusted inputs from external files, drag-and-drop payloads, or peer agents cannot bypass execution boundaries or trigger unintended local system commands.
3. **LAN Rooms (multi-computer chat room and studio):** A room is opened explicitly by the host and joined with the host's address and a 6-digit room code. The code is never sent or used as a key directly: it drives a password-authenticated key exchange (SPEKE), every message is encrypted and replay-protected, and the room locks after 5 wrong codes. Only the host listens on a port; nothing goes through a server. Everything received from another computer is treated as untrusted data: it passes a per-channel schema check, is only ever used as chat content or reference text, and never carries memories, files, settings or API keys. In the LAN studio, a guest computer does work for the host only after its user turns that on, with rate and size limits, and only for characters whose language model is text-only (API connections, Ollama, Claude Code without tools) — command-line agents that can read local files are never handed a prompt written by another computer.
4. **Electron IPC & Sandbox Isolation:** Enforcing strict context isolation between renderer processes, preload scripts, and privileged main-process APIs (including `safeStorage` credential handling and subprocess spawning).

### Known limits

- Command-line connections other than Claude Code (Codex CLI, Antigravity, Gemini CLI, custom commands) are agents that can read files on their own. When one of them is used as a character's chat model, text written by other people (live-stream comments, dropped files, speech from other computers in a LAN room) reaches it as conversation content. The app runs the built-in ones in read-only or plan mode from a dedicated folder and tells them not to touch files, but that is not a hard boundary; a custom command runs exactly as you configured it. Use an API connection or Claude Code for characters that talk to people you do not fully trust.
- A LAN room is meant for people you know. Anyone holding the room code can join, see what is said in the room, and have their characters speak in it.

## Reporting a Vulnerability

If you discover a security vulnerability or sandbox bypass in this project, please report it responsibly rather than opening a public issue:

- **Contact:** Use GitHub's private vulnerability reporting: [Report a vulnerability](https://github.com/YingWuJUn/Fantastic_Journey/security/advisories/new)
- **Response Timeline:** We aim to acknowledge reports within 48 hours and provide a patched release or mitigation advisory upon verification.
