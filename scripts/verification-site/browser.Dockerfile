# 検証場の端末役。Playwright 公式イメージに、台本が読む playwright だけを足す(PC の localhost/ban:1 と同じ中身)
FROM mcr.microsoft.com/playwright:v1.64.1-noble
RUN mkdir -p /pw && cd /pw && npm init -y >/dev/null && npm i --no-fund --no-audit @playwright/test@1.64.1
