/* Runtime configuration.
   - Local dev: backend/server.js serves everything on :8080 (no CORS).
   - GitHub Pages: the deploy workflow overwrites this file with the
     production apiUrl (https://bajaj-capital-backend.vercel.app/api/chat). */
window.BC_CONFIG = window.BC_CONFIG || {};
window.BC_CONFIG.zenithApiKey = 'llm_Vz0CzUT2TbP0xruxgepiD9zsU_q3gqM64Qk05yau8vI';
window.BC_CONFIG.apiUrl = 'http://localhost:8080/api/chat';