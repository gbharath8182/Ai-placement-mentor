function _activitySignedIn() {
    if (typeof isAuthenticated === "function") return isAuthenticated();
    return Boolean((typeof getUser === "function" && getUser()) || (typeof getAccessToken === "function" && getAccessToken()));
}

async function trackActivity(activityType, minutesSpent = 1, topicSlug = null) {
    if (typeof authFetch !== "function" || !_activitySignedIn()) return;

    try {
        await authFetch("/activity/log", {
            method: "POST",
            body: {
                activity_type: activityType,
                minutes_spent: minutesSpent,
                topic_slug: topicSlug
            }
        });
    } catch (err) {
        console.warn("Activity tracking failed:", err);
    }
}
