export const metadata = {
    title: "Node MCP Server",
    description: "Node.js MCP Server hosted on Vercel"
};

export default function RootLayout({ children }) {
    return (
        <html lang="fr">
            <body>{children}</body>
        </html>
    );
}