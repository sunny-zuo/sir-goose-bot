export const uwflowEndpoint = 'https://uwflow.com/graphql';
export const uwflowQuery = `
    query getCourse($code: String) {
        course(where: { code: { _eq: $code } }) {
            code
            name
            description
            antireqs
            prereqs
            rating {
                liked
                easy
                useful
            }
        }
    }
`;
