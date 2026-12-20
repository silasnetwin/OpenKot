import { installProcessHook } from "./procHook.js";

// Erster Import des CLI-Starts: patcht child_process, bevor MCP-SDK oder
// andere Pakete ihre Prozess-Helfer laden.
installProcessHook();
