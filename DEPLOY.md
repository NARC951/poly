# PolyEdge Deployment Notes

## Environment variables

Set these on your production server:

```bash
PORT=3100
APP_URL=https://yourdomain.com
STRIPE_SECRET_KEY=sk_live_...
STRIPE_PRICE_ID=price_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

`STRIPE_SECRET_KEY` and `STRIPE_PRICE_ID` enable Stripe Checkout subscriptions. Without them, the app shows a local-only Dev Activate button for testing.

## Run on a VPS

```bash
git clone <your-repo-url>
cd <your-repo-folder>
npm start
```

For a persistent process:

```bash
npm install -g pm2
PORT=3100 APP_URL=https://yourdomain.com pm2 start server.js --name polyedge
pm2 save
```

## Nginx reverse proxy

```nginx
server {
  server_name yourdomain.com;

  location / {
    proxy_pass http://localhost:3100;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

Use Certbot or your host's SSL tool to add HTTPS.

## Stripe setup

1. Create a recurring product and price in Stripe.
2. Put the price id into `STRIPE_PRICE_ID`.
3. Add a webhook endpoint:

```text
https://yourdomain.com/stripe/webhook
```

Subscribe it to:

```text
checkout.session.completed
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
```

4. Put the webhook signing secret into `STRIPE_WEBHOOK_SECRET`.

## Product/legal note

Keep the app positioned as research and simulation software unless you get legal review for live trading, investment advice, automated execution, or regulated-market claims.
