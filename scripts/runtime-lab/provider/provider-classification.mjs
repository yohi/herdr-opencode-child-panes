export function classifyCurrentTurn(messages, markers) {
  const currentUserIndex = messages.findLastIndex((message) => message?.role === "user");
  const currentUser = currentUserIndex < 0 ? undefined : messages[currentUserIndex];
  const currentTurn = currentUserIndex < 0 ? [] : messages.slice(currentUserIndex);
  const currentToolCallIds = new Set(
    currentTurn
      .filter((message) => message?.role === "assistant")
      .flatMap((message) =>
        Array.isArray(message.tool_calls)
          ? message.tool_calls
              .map((call) => call?.id)
              .filter((id) => typeof id === "string" && id.length > 0)
          : [],
      ),
  );
  const matchedToolResultIds = currentTurn
    .filter(
      (message) =>
        message?.role === "tool" &&
        typeof message.tool_call_id === "string" &&
        currentToolCallIds.has(message.tool_call_id),
    )
    .map((message) => message.tool_call_id);
  const hasAllToolResults =
    currentToolCallIds.size > 0 &&
    [...currentToolCallIds].every((id) => matchedToolResultIds.includes(id));
  const current = JSON.stringify(currentUser ?? {});
  const isRoot = current.includes(markers.rootMarker);
  return {
    isRoot,
    isChild: !isRoot && current.includes(markers.childMarker),
    currentUser,
    currentUserIndex,
    currentTurn,
    currentToolCallIds: [...currentToolCallIds],
    matchedToolResultIds,
    hasAllToolResults,
  };
}
