# Store Core

Store Core is a mobile-first retail workspace with a Rust/WebAssembly frontend, a Node.js/Express API and MySQL in production. The checkout supports camera scanning, keyboard barcode scanners with an Enter suffix, and manual barcode entry.

## Run locally

Use Node.js 22 or later. Install Rust, the wasm32-unknown-unknown target, and wasm-pack to rebuild the frontend.

    npm ci
    npm run build
    npm test

For local development set OWNER_EMAIL and OWNER_INITIAL_PASSWORD in the shell environment before running npm start. The initial owner is provisioned on first startup. SQLite stores local records under data/ and can be relocated with SQLITE_PATH. Opening http://localhost:3000 brings up the app. Local accounts start with a required password change.

Run npm run build:frontend after editing Rust, then npm run build. The two generated files public/wasm/store_core.js and public/wasm/store_core_bg.wasm are checked into Git so Hostinger can install and deploy the app using Node.js alone. Keep both files in sync with the Rust source.

## Hostinger and GitHub

1. Create store.aleemcore.com as its own website and choose a Node.js app. Connect the GitHub project Aleem33/Store-Core, branch main.
2. Select Express, Node 22, root directory ., build script build, and entry file server/index.mjs.
3. Create a dedicated MySQL database in the same hosting account. Set the runtime values listed in .env.example in hPanel. DB_HOST is 127.0.0.1.
4. Deploy and verify /healthz over HTTPS. Sign in with the bootstrap platform account and change its password. Remove OWNER_INITIAL_PASSWORD from the Hostinger environment after the owner record exists.
5. In Stores, register each shop with its owner email, a temporary password, an expiry date and an amount due. In Payment details, configure the shared bank instructions and upload the payment QR.

## Store workflows

- Use Inventory to add products and assign barcodes. Record purchases to create batches and receive stock. A purchase can be paid from an account or recorded on credit.
- POS uses available, non-expired batches in earliest-expiry order. Open the receipt to print it. Process partial returns from the original sale or purchase.
- Finance records cash and bank activity, transfers, deposits, expenses and supplier payments. Every entry has an actor and amount. Stock adjustments record their quantity and reason.
- Each store owner controls staff permissions and can reset staff passwords. A store owner can see payment details in Subscription when the store is active or expired. The platform owner manages subscriptions and store-owner password resets. Temporary passwords can contain spaces or punctuation and need at least six characters.

- Use POS to type quantities and apply inline PKR or percentage discounts per line or to the bill. Pick a batch when a product has multiple sellable batches, or change it in the cart. A partial or zero payment needs a registered customer. Use Customers to see outstanding sales and Finance access to collect payments.
- Choose New quotation in POS to save and print a price quote. Quotations leave inventory and account balances untouched.
- Finance → Cash closing compares counted cash with the ledger for an account and business date. Closing records show the variance and can be printed.
- Reports includes sales, purchases, inventory and batches, finance activity, customer debt, daily cash closings and quotations. Export A4 PDFs or open a print preview.
- Store owners can choose their default paper size and turn on automatic printing after checkout under My account → Receipt settings. Print menus offer A4 and 58 mm or 80 mm thermal previews. Install the USB printer’s driver on the device running the browser, choose the correct paper size, turn off browser headers and footers, and choose the printer in the print dialog. Store owners set the printed business details and up to three footers under My account → Receipt settings.

Store owners can upload bank payment evidence under **Subscription → Payment receipts**. Platform owners review the file and confirm or reject payment for its selected billing month. Subscription expiry and due amounts are managed under **Stores**.

Digital payments are recorded against an account manually. The renewal QR and bank details display payment instructions for store owners, and the platform owner updates balances and renewals after receiving payment.
