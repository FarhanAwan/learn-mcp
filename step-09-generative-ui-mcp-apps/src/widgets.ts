// The three screens, served as MCP Apps resources (ui://).
//
// A tool names its screen in _meta.ui.resourceUri. An app that can show screens
// reads that resource, puts the page in a locked frame, and hands it the tool's
// result. An app that can't just ignores the pointer and uses the text answer.
//
// The pages come from `npm run build:widgets` (widgets/dist/): one HTML file each,
// with React, the MCP Apps SDK and the styles inside. They hold no company's data
// and no secret: every company gets the same page, and the data arrives separately
// in the tool result, which went through the tenant checks.

import type { McpServer } from "@modelcontextprotocol/server";
import { EXTENSION_ID, registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import orderFormHtml from "../widgets/dist/order-form.html?raw";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart.html?raw";

export const WIDGETS = {
  ordersTable: {
    uri: "ui://stockroom/orders-table.html",
    title: "Orders table",
    description: "A table of orders, one row each, with their lines on request and buttons for the next and previous page.",
    html: ordersTableHtml,
  },
  salesChart: {
    uri: "ui://stockroom/sales-chart.html",
    title: "Sales chart",
    description: "A chart of revenue by month, product or customer, with buttons to switch between the three and a table of the numbers.",
    html: salesChartHtml,
  },
  orderForm: {
    uri: "ui://stockroom/order-form.html",
    title: "Order form",
    description: "A form to fill in one new order, check it and save it.",
    html: orderFormHtml,
  },
} as const;

/** What the server says about itself: it can serve MCP Apps screens. */
export const WIDGET_CAPABILITY = { extensions: { [EXTENSION_ID]: {} } };

/** What goes in a tool's _meta to link it to its screen. */
export const showsWidget = (widget: { uri: string }) => ({ ui: { resourceUri: widget.uri } });

// The frame may reach nothing outside itself: no API, no script, font or image
// from anywhere. Everything it needs is in the page or comes through the host.
const PAGE_RULES = { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true };

export function registerWidgets(server: McpServer) {
  for (const { uri, title, description, html } of Object.values(WIDGETS)) {
    registerAppResource(server, title, uri, { title, description, _meta: { ui: PAGE_RULES } }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: { ui: PAGE_RULES } }],
    }));
  }
}
