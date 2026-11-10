import React from 'react';
import { Box, Text } from 'ink';
export function Log({ rows }: { rows: Array<{ seq: number; text: string }> }) {
  return <Box flexDirection="column" borderStyle="single" paddingX={1}><Text bold>事件日志</Text>{rows.map(row => <Text key={row.seq}>{row.text}</Text>)}</Box>;
}
