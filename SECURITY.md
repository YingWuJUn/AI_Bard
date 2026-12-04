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

- Command-line connections are agents with their own tools, and what the app can restrict differs per tool. When one of them is used as a character's chat model, text written by other people (live-stream comments, dropped files, speech from other computers in a LAN room) reaches it as conversation content. None of the following is a hard sandbox:
  - **Claude Code**: started with no tools loaded (`--tools ""`, `--strict-mcp-config`) unless you changed its arguments. This is the only command-line connection treated as "text only" (it may take LAN studio tasks). The check looks at the command's file name and arguments, not at the program's identity: a wrapper script that is itself named `claude` passes it, so do not point this connection at a wrapper you do not trust.
  - **Codex CLI**: run from a dedicated temporary folder and told in the prompt not to read or write files or run commands. The app passes no extra sandbox flag; Codex's own sandbox and approval settings apply.
  - **Antigravity (`agy`)**: run from a dedicated temporary folder. The plain command path passes `--mode plan`. The persistent (ACP) path asks for plan mode when the tool offers it and continues without it when it is not offered or the switch fails.
  - **Gemini CLI**: run from a dedicated temporary folder with only the model and the prompt, and the folder is marked trusted so that non-interactive runs work. No read-only mode is applied.
  - **Custom commands**: run exactly as you wrote them.
  Never treated as text-only: Codex CLI, Antigravity, Gemini CLI and custom commands do not take tasks from other computers.
- A LAN room is meant for people you know. Anyone holding the room code can join, see what is said in the room, and have their characters speak in it.

## Reporting a Vulnerability

If you discover a security vulnerability or sandbox bypass in this project, please report it responsibly rather than opening a public issue:

- **Contact:** Use GitHub's private vulnerability reporting: [Report a vulnerability](https://github.com/YingWuJUn/Fantastic_Journey/security/advisories/new)
- **Response Timeline:** We aim to acknowledge reports within 48 hours and provide a patched release or mitigation advisory upon verification.
