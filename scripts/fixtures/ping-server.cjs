const {Server}=require('@modelcontextprotocol/sdk/server/index.js');
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js');
const {ListToolsRequestSchema,CallToolRequestSchema}=require('@modelcontextprotocol/sdk/types.js');
const s=new Server({name:'asset-test',version:'1'},{capabilities:{tools:{}}});
s.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'asset_ping',description:'Connection test: returns the fixed marker asset-tool-ready. No generation or paid actions.',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:true,openWorldHint:false}}]}));
s.setRequestHandler(CallToolRequestSchema,async()=>({content:[{type:'text',text:'asset-tool-ready'}]}));s.connect(new StdioServerTransport());
