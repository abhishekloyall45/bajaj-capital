# Vercel Deployment Instructions

## 1. Install Vercel CLI
```bash
npm i -g vercel
```

## 2. Login to Vercel
```bash
vercel login
```

## 3. Set the API key as an environment variable
```bash
vercel env add ZENITH_API_KEY
```
When prompted, paste: `llm_Vz0CzUT2TbP0xruxgepiD9zsU_q3gqM64Qk05yau8vI`

## 4. Deploy
```bash
vercel --prod
```

## 5. Get the proxy URL
After deployment, Vercel will output a URL like:
`https://bajaj-capital.vercel.app`

The proxy endpoint will be:
`https://bajaj-capital.vercel.app/api/proxy`

## 6. Update the site
Once you have the Vercel URL, update `assets/js/site.js` line 47:
```javascript
const API_URL = 'https://your-vercel-url.vercel.app/api/proxy';
```

## 7. Commit and push
```bash
git add .
git commit -m "Add Vercel CORS proxy for workspace API"
git push origin main
```