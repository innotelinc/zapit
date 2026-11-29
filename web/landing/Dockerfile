FROM nginx:1.27-alpine

COPY index.html /usr/share/nginx/html/index.html
COPY .nojekyll /usr/share/nginx/html/.nojekyll
COPY unity-theme.css /usr/share/nginx/html/unity-theme.css
COPY unity-theme.js /usr/share/nginx/html/unity-theme.js

EXPOSE 80
