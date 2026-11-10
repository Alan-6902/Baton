import React from 'react';
import { Box, Text } from 'ink';
export function Status({ attention, tickets }: { attention: Array<{ id: string; question: string; origin: string }>; tickets: Record<string, Array<{ id: string; subject: string }>> }) {
  return <Box flexGrow={1} flexDirection="column" borderStyle="single" paddingX={1}><Text bold>任务状态</Text>{attention.length > 0 && <><Text bold>待人工</Text>{attention.map(row => <Text key={row.id}>{row.origin}: {row.question}</Text>)}</>}{Object.entries(tickets).map(([stage, rows]) => rows.length > 0 && <Box key={stage} flexDirection="column"><Text>{stage}</Text>{rows.map(row => <Text key={row.id}>  {row.subject.slice(0, 60)}</Text>)}</Box>)}</Box>;
}
