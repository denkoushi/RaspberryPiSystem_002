# 検証場の端末役。Playwright 公式イメージに、台本が使う playwright と、DB を読むための pg(8系)だけを足す
FROM mcr.microsoft.com/playwright:v1.64.1-noble
RUN mkdir -p /pw && cd /pw && npm init -y >/dev/null && npm i --no-fund --no-audit @playwright/test@1.64.1 pg@8.23.1
