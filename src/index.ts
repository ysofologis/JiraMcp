import 'dotenv/config';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import pRetry from 'p-retry';
import * as z from 'zod';

interface JiraIssue {
  key: string;
  fields: {
    [key: string]: any;
  };
}

interface JiraSearchResponse {
  issues: JiraIssue[];
  total: number;
  startAt: number;
  maxResults: number;
}

interface GetIssuesByJQLParams {
  jql: string;
  maxResults?: number;
}

interface CreateIssueParams {
  projectKey?: string;
  summary: string;
  description: string;
  issueType?: string;
}

const jiraHost = process.env.JIRA_HOST;
if (!jiraHost) {
  throw new Error('JIRA_HOST environment variable is required');
}
const jiraAuth = {
  email: process.env.JIRA_EMAIL!,
  apiToken: process.env.JIRA_API_TOKEN!,
};

const getJiraHeaders = () => ({
  'Accept': 'application/json',
  'Content-Type': 'application/json',
  'Authorization': `Basic ${Buffer.from(`${jiraAuth.email}:${jiraAuth.apiToken}`).toString('base64')}`,
});

const jiraFetch = async (path: string, options?: RequestInit): Promise<any> => {
  const url = `${jiraHost.startsWith('http') ? jiraHost : `https://${jiraHost}`}/rest/api/3${path}`;
  console.error(`[Jira Fetch] URL: ${url}`);
  console.error(`[Jira Fetch] Method: ${options?.method || 'GET'}`);
  if (options?.body) {
    console.error(`[Jira Fetch] Body: ${options.body}`);
  }

  const response = await fetch(url, {
    ...options,
    headers: {
      ...getJiraHeaders(),
      ...options?.headers,
    },
  });

  console.error(`[Jira Fetch] Status: ${response.status} ${response.statusText}`);
  const responseText = await response.text();
  console.error(`[Jira Fetch] Response: ${responseText}`);

  if (!response.ok) {
    throw new Error(`Jira API error: ${response.status} ${response.statusText} - ${responseText}`);
  }

  return JSON.parse(responseText);
};

const server = new McpServer({
  name: 'jira-mcp',
  version: '1.0.0',
});

server.registerTool(
  'getIssuesByJQL',
  {
    description: 'Fetch Jira issues using a JQL query',
    inputSchema: z.object({
      jql: z.string().describe('JQL string (e.g., project = TEST)'),
      maxResults: z.number().describe('Limit results').optional().default(50),
    }),
  },
  async ({ jql, maxResults = 50 }: GetIssuesByJQLParams) => {
    console.error(`Running JQL: ${jql}`);
    console.error(`[Jira Fetch] JQL: ${jql}`);
    console.error(`[Jira Fetch] Max Results: ${maxResults}`);

    const response = await pRetry(
      async () =>
        await jiraFetch(`/search/jql`, {
          method: 'POST',
          body: JSON.stringify({ jql, maxResults }),
        }),
      {
        retries: 3,
        onFailedAttempt: (error: any) => {
          console.error(`Attempt ${error.attemptNumber} failed: ${error.message || error}`);
          if (error.cause) {
            console.error(`Cause: ${error.cause}`);
          }
        },
      }
    ) as JiraSearchResponse;

    console.error(`Found ${response.issues?.length || 0} issues`);

    return {
      content: [{ type: 'text', text: JSON.stringify(response.issues, null, 2) }],
    };
  }
);

server.registerTool(
  'createIssue',
  {
    description: 'Create a new Jira issue',
    inputSchema: z.object({
      projectKey: z.string().describe('Project key (e.g., TEST)').optional(),
      summary: z.string().describe('Issue title'),
      description: z.string().describe('Issue details'),
      issueType: z.string().describe('Type (Task, Bug, etc.)').optional().default('Task'),
    }),
  },
  async ({
    projectKey,
    summary,
    description,
    issueType = 'Task',
  }: CreateIssueParams) => {
    const finalProjectKey = projectKey || process.env.JIRA_DEFAULT_PROJECT;
    if (!finalProjectKey) {
      throw new Error('Project key is required. Please provide a project key or set JIRA_DEFAULT_PROJECT environment variable.');
    }
    console.error(`Creating issue in ${finalProjectKey}`);

    const issue = await pRetry(
      async () =>
        await jiraFetch('/issue', {
          method: 'POST',
          body: JSON.stringify({
            fields: {
              project: { key: finalProjectKey },
              summary,
              description,
              issuetype: { name: issueType },
            },
          }),
        }),
      {
        retries: 3,
        onFailedAttempt: (error: any) => {
          console.error(`Attempt ${error.attemptNumber} failed: ${error.message || error}`);
          if (error.cause) {
            console.error(`Cause: ${error.cause}`);
          }
        },
      }
    );

    console.error(`Created issue: ${issue.key}`);

    return {
      content: [{ type: 'text', text: JSON.stringify(issue, null, 2) }],
    };
  }
);

server.registerTool(
  'getIssueById',
  {
    description: 'Get full information about a Jira issue including title, description, assignee, status, etc.',
    inputSchema: z.object({
      issueKey: z.string().describe('Issue key (e.g., PROJ-123)'),
    }),
  },
  async ({ issueKey }: { issueKey: string }) => {
    console.error(`Fetching issue: ${issueKey}`);

    const fieldsParam = process.env.JIRA_ISSUE_FIELDS || 'summary,description,assignee,status,issuetype,project,priority,created,updated,reporter,project,labels,comments';
    
    const issue = await pRetry(
      async () =>
        await jiraFetch(`/issue/${issueKey}?fields=${encodeURIComponent(fieldsParam)}`),
      {
        retries: 3,
        onFailedAttempt: (error: any) => {
          console.error(`Attempt ${error.attemptNumber} failed: ${error.message || error}`);
          if (error.cause) {
            console.error(`Cause: ${error.cause}`);
          }
        },
      }
    );

    console.error(`Fetched issue: ${issue.key}`);

    return {
      content: [{ type: 'text', text: JSON.stringify(issue, null, 2) }],
    };
  }
);

server.registerTool(
  'updateIssueDescription',
  {
    description: 'Update the description of a Jira issue',
    inputSchema: z.object({
      issueKey: z.string().describe('Issue key (e.g., PROJ-123)'),
      description: z.string().describe('New description content'),
    }),
  },
  async ({ issueKey, description }: { issueKey: string; description: string }) => {
    console.error(`Updating description for: ${issueKey}`);

    const response = await pRetry(
      async () =>
        await jiraFetch(`/issue/${issueKey}`, {
          method: 'PUT',
          body: JSON.stringify({
            fields: {
              description,
            },
          }),
        }),
      {
        retries: 3,
        onFailedAttempt: (error: any) => {
          console.error(`Attempt ${error.attemptNumber} failed: ${error.message || error}`);
          if (error.cause) {
            console.error(`Cause: ${error.cause}`);
          }
        },
      }
    );

    console.error(`Updated description for: ${issueKey}`);

    return {
      content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
    };
  }
);

server.registerTool(
  'addCommentToIssue',
  {
    description: 'Add a comment to a Jira issue',
    inputSchema: z.object({
      issueKey: z.string().describe('Issue key (e.g., PROJ-123)'),
      comment: z.string().describe('Comment content'),
    }),
  },
  async ({ issueKey, comment }: { issueKey: string; comment: string }) => {
    console.error(`Adding comment to: ${issueKey}`);

    const response = await pRetry(
      async () =>
        await jiraFetch(`/issue/${issueKey}/comment`, {
          method: 'POST',
          body: JSON.stringify({
            body: comment,
          }),
        }),
      {
        retries: 3,
        onFailedAttempt: (error: any) => {
          console.error(`Attempt ${error.attemptNumber} failed: ${error.message || error}`);
          if (error.cause) {
            console.error(`Cause: ${error.cause}`);
          }
        },
      }
    );

    console.error(`Added comment to: ${issueKey}`);

    return {
      content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Jira MCP Server is running');
}

main().catch((err) => console.error('Error:', err));
