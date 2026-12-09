import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
    plugins: [react()],
    server: {
        port: 3005,
        host: '127.0.0.1',
        proxy: {
            '/auth': 'http://127.0.0.1:3001',
            '/api': 'http://127.0.0.1:3001',
        },
    },
})
