/** Keep existing bookmarks usable while downloads and the interface use Verio. */
export const guides = [
  {
    title: 'Your first campaign',
    detail: 'Brief, editor, delivery and sign-off',
    filename: 'Verio_New_User_Onboarding_Guide.pdf',
  },
  {
    title: 'Account and service setup',
    detail: 'Admin access, providers and publishing',
    filename: 'Verio_Admin_Credentials_HOWTO_Guide.pdf',
  },
  {
    title: 'Authoring with MCP',
    detail: 'Local workflow, save tools and file checks',
    filename: 'Verio_Zero_API_MCP_Authoring_Guide.pdf',
  },
] as const;

export function guideFile(name: string) {
  return guides.find((g) => name === g.filename || name === g.filename.replace(/^Verio_/, 'Mustangmation_'))?.filename;
}
