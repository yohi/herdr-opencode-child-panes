export function classifyCurrentTurn(messages, markers) {
  const currentUser = [...messages].reverse().find((message) => message?.role === "user");
  const current = JSON.stringify(currentUser ?? {});
  const isRoot = current.includes(markers.rootMarker);
  return {
    isRoot,
    isChild: !isRoot && current.includes(markers.childMarker),
  };
}
