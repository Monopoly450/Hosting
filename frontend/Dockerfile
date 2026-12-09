# Шаг 1: Сборка статических файлов React
FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install

COPY . .
RUN npm run build

# Сборка автономного TypeScript-приложения HelpDesk & SLA Center (/helpdesk/)
RUN cd /app/helpdesk-ts && npm install && npm run build

# Шаг 2: Настройка Nginx для раздачи статики и проксирования
FROM nginx:alpine

RUN apk add --no-cache openssl

COPY --from=builder /app/dist /usr/share/nginx/html
COPY --from=builder /app/helpdesk-ts/dist /usr/share/nginx/html/helpdesk
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY nginx-locations.conf /etc/nginx/nginx-locations.conf
COPY start-nginx.sh /start-nginx.sh
RUN chmod +x /start-nginx.sh

EXPOSE 8080 8443 8081
CMD ["/start-nginx.sh"]
