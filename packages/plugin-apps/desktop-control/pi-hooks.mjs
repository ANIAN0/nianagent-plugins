export default function desktopSessionHook(pi, { currentApplication, lastToolContext }) {
  pi.on("session_shutdown", async () => {
    const context = lastToolContext();
    const finish = currentApplication()?.operations.endChatSession;
    if (context && finish) await finish.execute({}, context);
  });
}
